#![recursion_limit = "512"]
#[cfg(target_os = "linux")]
mod amp;
#[cfg(target_os = "linux")]
mod bounded_command;
#[cfg(target_os = "linux")]
mod creation_receipts;
#[cfg(target_os = "linux")]
mod docker;
#[cfg(target_os = "linux")]
mod files;
#[cfg(target_os = "linux")]
mod geo;
#[cfg(target_os = "linux")]
mod helix_update;
#[cfg(target_os = "linux")]
mod hook_install;
#[cfg(target_os = "linux")]
mod host;
#[cfg(target_os = "linux")]
mod hub;
#[cfg(target_os = "linux")]
mod inventory;
#[cfg(target_os = "linux")]
mod native;
#[cfg(target_os = "linux")]
mod network;
#[cfg(target_os = "linux")]
mod packages;
#[cfg(target_os = "linux")]
mod security;
#[cfg(target_os = "linux")]
mod server_files;
#[cfg(target_os = "linux")]
mod upnp;

#[cfg(target_os = "linux")]
use amp::{AmpClient, AmpInventory, AmpInventoryIssue, AmpServer};
#[cfg(target_os = "linux")]
use clap::Parser;
#[cfg(target_os = "linux")]
use files::{FileManager, MAX_CONFIGURED_ROOTS, StorageAnalysisManager};
#[cfg(target_os = "linux")]
use helix_privd::{
    BrokerClient, BrokerRequest, BrokerResponse, DockerContainerActionKind, FileUploadPurpose,
    FileUploadTarget, GameCreateSpec, GameKind, HookServiceAction, MinecraftCreateSpec,
    MinecraftModpackCreateSpec, MinecraftSettingsPatch, MinecraftSoftware, PackageUpdateCandidate,
    PalworldCreateSpec, ServerMigrateSource, ServerMigrateSpec, ServerNetworkExposure,
    TerrariaCreateSpec, TerrariaSoftware, VRisingCreateSpec, ValheimCreateSpec, migrate_plan,
    read_frame, write_frame,
};
#[cfg(target_os = "linux")]
use helix_update::{HelixUpdateConfig, HelixUpdateManager};
#[cfg(target_os = "linux")]
use hook_install::{HookInstaller, HookInstallerConfig};
#[cfg(target_os = "linux")]
use host::{HostControl, HostControlConfig};
#[cfg(target_os = "linux")]
use hub::{Hub, HubConfig};
#[cfg(target_os = "linux")]
use native::{NativeConfig, NativeManager};
#[cfg(target_os = "linux")]
enum BackupTask {
    Verify,
    Restore,
}
#[cfg(target_os = "linux")]
use network::{GamePortMapping, NetworkConfig, NetworkManager, exposure_ports};
#[cfg(target_os = "linux")]
use packages::{PackageConfig, PackageManager};
#[cfg(target_os = "linux")]
use serde::{Deserialize, Serialize};
#[cfg(target_os = "linux")]
use serde_json::{Value, json};
#[cfg(target_os = "linux")]
use std::{
    collections::{HashMap, HashSet},
    error::Error,
    fs, io,
    os::unix::{fs::PermissionsExt as _, net::UnixListener},
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicUsize, Ordering},
    },
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
#[cfg(target_os = "linux")]
use uuid::Uuid;

/// The dashboard lists servers every few seconds. When AMP keeps failing, back
/// off briefly between attempts (a hung AMP would otherwise stall every list
/// for the API timeout) and log a repeated error only every ten minutes.
#[cfg(target_os = "linux")]
struct AmpListGate {
    state: Mutex<AmpListState>,
}

#[cfg(target_os = "linux")]
#[derive(Default)]
struct AmpListState {
    retry_after: Option<Instant>,
    last_error: Option<String>,
    last_logged: Option<Instant>,
}

#[cfg(target_os = "linux")]
const AMP_FAILURE_BACKOFF: Duration = Duration::from_secs(15);
#[cfg(target_os = "linux")]
const AMP_REPEAT_LOG_INTERVAL: Duration = Duration::from_secs(600);

#[cfg(target_os = "linux")]
static AMP_LIST_GATE: AmpListGate = AmpListGate {
    state: Mutex::new(AmpListState {
        retry_after: None,
        last_error: None,
        last_logged: None,
    }),
};

#[cfg(target_os = "linux")]
impl AmpListGate {
    fn should_try(&self, now: Instant) -> bool {
        self.state.lock().map_or(true, |state| {
            state.retry_after.is_none_or(|after| now >= after)
        })
    }

    fn succeeded(&self) {
        if let Ok(mut state) = self.state.lock() {
            *state = AmpListState::default();
        }
    }

    /// Record a failure; returns whether it should be logged.
    fn failed(&self, error: &str, now: Instant) -> bool {
        let Ok(mut state) = self.state.lock() else {
            return true;
        };
        state.retry_after = Some(now + AMP_FAILURE_BACKOFF);
        let changed = state.last_error.as_deref() != Some(error);
        let due = state
            .last_logged
            .is_none_or(|logged| now.saturating_duration_since(logged) >= AMP_REPEAT_LOG_INTERVAL);
        if changed || due {
            state.last_error = Some(error.to_owned());
            state.last_logged = Some(now);
            true
        } else {
            false
        }
    }
}

#[cfg(target_os = "linux")]
const MAX_CONNECTIONS: usize = 32;
#[cfg(target_os = "linux")]
const MAX_JOBS: usize = 64;

#[cfg(target_os = "linux")]
#[derive(Debug, Parser)]
#[command(
    name = "helix-privd",
    version,
    about = "Typed privileged host broker for Helix"
)]
struct Args {
    #[arg(long, default_value = "/etc/helix/privd.json")]
    config: PathBuf,
    #[arg(long, hide = true)]
    finalize_pending_update: bool,
    #[arg(long, value_name = "SCHEDULE_ID", hide = true)]
    trigger_recurring_reboot: Option<String>,
    #[arg(long, value_name = "SCHEDULE_ID", hide = true)]
    trigger_docker_cleanup: Option<String>,
}

#[cfg(target_os = "linux")]
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct BrokerConfig {
    socket: PathBuf,
    amp_credentials: Option<PathBuf>,
    managed_roots: Vec<PathBuf>,
    #[serde(default)]
    analysis_roots: Vec<PathBuf>,
    native: Option<NativeConfig>,
    #[serde(default)]
    host_control: HostControlConfig,
    #[serde(default)]
    network: NetworkConfig,
    #[serde(default)]
    packages: PackageConfig,
    #[serde(default)]
    hook_installer: HookInstallerConfig,
    #[serde(default)]
    helix_update: HelixUpdateConfig,
    #[serde(default)]
    hub: HubConfig,
}

#[cfg(target_os = "linux")]
struct ResolvedMigrate {
    source_kind: &'static str,
    source_id: String,
    source_name: String,
    source_path: PathBuf,
    game_root: PathBuf,
    game: GameKind,
    running: bool,
    status: String,
    software_raw: String,
    version_raw: String,
    memory_mb: u32,
    max_players: u16,
    amp_instance_name: Option<String>,
    source_game_port: Option<u16>,
    source_start_on_boot: bool,
}

#[cfg(target_os = "linux")]
enum ServerTrial {
    Modpack {
        installed_version_id: String,
        version_id: String,
    },
    Clone {
        include_world: bool,
    },
}

#[cfg(target_os = "linux")]
struct BrokerContext {
    files: FileManager,
    storage: StorageAnalysisManager,
    amp: Option<Arc<AmpClient>>,
    native: Option<Arc<NativeManager>>,
    host: Option<Arc<HostControl>>,
    network: NetworkManager,
    packages: PackageManager,
    helix_update: HelixUpdateManager,
    hook_installer: Arc<HookInstaller>,
    hub: Option<Arc<Hub>>,
    power_gate: Mutex<()>,
    jobs: Mutex<HashMap<String, JobRecord>>,
    /// Where job records are kept so they survive a broker restart.
    jobs_path: Option<PathBuf>,
}

#[cfg(target_os = "linux")]
#[derive(Clone, Debug, Deserialize, Serialize)]
struct JobRecord {
    id: String,
    kind: String,
    status: JobState,
    stage: String,
    progress_percent: u8,
    created_at_unix_ms: u64,
    updated_at_unix_ms: u64,
    result: Option<Value>,
    error: Option<String>,
    #[serde(default)]
    token_creation: bool,
    #[serde(skip)]
    resource_key: Option<String>,
    #[serde(skip)]
    reuse_key: Option<String>,
}

#[cfg(target_os = "linux")]
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
enum JobState {
    Queued,
    Running,
    Complete,
    Failed,
}

#[cfg(target_os = "linux")]
fn amp_hook_card(amp: Option<&AmpClient>) -> Value {
    match amp {
        Some(amp) => match amp.list_servers() {
            Ok(inventory) => {
                let memory = inventory
                    .servers
                    .iter()
                    .map(|server| server.memory_used_mb.saturating_mul(1024 * 1024))
                    .sum::<u64>();
                let cpu = inventory
                    .servers
                    .iter()
                    .map(|server| server.cpu_percent)
                    .sum::<f64>();
                json!({
                    "id": "amp",
                    "kind": "api",
                    "installed": true,
                    "active": true,
                    "active_state": if inventory.issue_count == 0 { "connected" } else { "degraded" },
                    "enabled": true,
                    "enabled_state": "configured",
                    "controllable": false,
                    "actions": [],
                    "instance_count": inventory.servers.len(),
                    "unverified_instance_count": inventory.issue_count,
                    "panel_port": amp.public_panel_port(),
                    "memory_used_bytes": if memory > 0 { Value::from(memory) } else { Value::Null },
                    "cpu_percent": if inventory.servers.iter().any(|server| server.cpu_percent > 0.0) { Value::from(cpu) } else { Value::Null },
                    "error": Value::Null
                })
            }
            Err(error) => json!({
                "id": "amp",
                "kind": "api",
                "installed": true,
                "active": false,
                "active_state": "unavailable",
                "enabled": true,
                "enabled_state": "configured",
                "controllable": false,
                "actions": [],
                "panel_port": amp.public_panel_port(),
                "error": error
            }),
        },
        None => json!({
            "id": "amp",
            "kind": "api",
            "installed": false,
            "active": false,
            "active_state": "not_configured",
            "enabled": false,
            "enabled_state": "not_configured",
            "controllable": false,
            "actions": [],
            "error": Value::Null
        }),
    }
}

#[cfg(target_os = "linux")]
fn push_docker_hook_cards(hooks: &mut Vec<Value>, docker: Value) {
    let containers = docker
        .get("containers")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let running = containers
        .iter()
        .filter(|item| item.get("running").and_then(Value::as_bool) == Some(true))
        .count();
    let memory = containers
        .iter()
        .filter_map(|item| item.get("memory_used_bytes").and_then(Value::as_u64))
        .sum::<u64>();
    let cpu = containers
        .iter()
        .filter_map(|item| item.get("cpu_percent").and_then(Value::as_f64))
        .sum::<f64>();
    let portainer = docker.get("portainer").cloned().unwrap_or(Value::Null);
    let installed = docker.get("docker_installed").and_then(Value::as_bool) == Some(true);
    let portainer_running = portainer.get("running").and_then(Value::as_bool) == Some(true);
    let portainer_detected = portainer.get("detected").and_then(Value::as_bool) == Some(true);
    hooks.push(json!({
        "id": "docker",
        "kind": "docker",
        "installed": installed,
        "active": running > 0,
        "active_state": if installed { if running > 0 { "running" } else { "idle" } } else { "unavailable" },
        "enabled": installed,
        "enabled_state": if installed { "installed" } else { "not_found" },
        "controllable": false,
        "actions": [],
        "instance_count": containers.len(),
        "unverified_instance_count": Value::Null,
        "panel_port": Value::Null,
        "panel_scheme": Value::Null,
        "memory_used_bytes": if memory > 0 { Value::from(memory) } else { Value::Null },
        "cpu_percent": if cpu > 0.0 { Value::from(cpu) } else { Value::Null },
        "error": docker.get("error").cloned().unwrap_or(Value::Null)
    }));
    hooks.push(json!({
        "id": "portainer",
        "kind": "panel",
        "installed": portainer_detected,
        "active": portainer_running,
        "active_state": if portainer_detected {
            if portainer_running { "running" } else { "stopped" }
        } else {
            "not_found"
        },
        "enabled": portainer_detected,
        "enabled_state": if portainer_detected { "detected" } else { "not_found" },
        "controllable": false,
        "actions": [],
        "instance_count": if portainer_detected { 1 } else { 0 },
        "unverified_instance_count": Value::Null,
        "panel_port": portainer.get("panel_port").cloned().unwrap_or(Value::Null),
        "panel_scheme": portainer.get("panel_scheme").cloned().unwrap_or(Value::Null),
        "memory_used_bytes": Value::Null,
        "cpu_percent": Value::Null,
        "error": Value::Null
    }));
}

#[cfg(target_os = "linux")]
fn push_unavailable_docker_hook_cards(hooks: &mut Vec<Value>, error: String) {
    hooks.push(json!({
        "id": "docker",
        "kind": "docker",
        "installed": false,
        "active": false,
        "active_state": "unavailable",
        "enabled": false,
        "enabled_state": "unavailable",
        "controllable": false,
        "actions": [],
        "error": error
    }));
    hooks.push(json!({
        "id": "portainer",
        "kind": "panel",
        "installed": false,
        "active": false,
        "active_state": "not_found",
        "enabled": false,
        "enabled_state": "not_found",
        "controllable": false,
        "actions": [],
        "panel_port": Value::Null,
        "panel_scheme": Value::Null,
        "error": Value::Null
    }));
}

#[cfg(target_os = "linux")]
impl BrokerContext {
    fn dispatch(self: &Arc<Self>, request: BrokerRequest) -> BrokerResponse {
        // Storage can expose the same directory as the server Files tab.
        // A write through either view must not race the atomic import swap.
        let _storage_guard = match self
            .native
            .as_ref()
            .map(|native| native.lock_storage_write(&request, &self.files))
            .transpose()
        {
            Ok(guard) => guard,
            Err(message) => return BrokerResponse::failure(problem_code(&message), message),
        };
        let result = match request {
            BrokerRequest::HostInventory {} => inventory::collect().and_then(to_value),
            BrokerRequest::DriveInventory { temperatures } => {
                inventory::drives::collect(temperatures).and_then(to_value)
            }
            BrokerRequest::NetworkInventory {} => self.network_inventory(),
            BrokerRequest::GlobeSnapshot {} => self.globe_snapshot(),
            BrokerRequest::GamePortPolicy { game } => self
                .native
                .as_deref()
                .ok_or_else(|| "the Helix server manager is not configured".to_owned())
                .and_then(|native| native.game_port_policy(game)),
            BrokerRequest::SetGamePortPolicy { policy } => self
                .native
                .as_deref()
                .ok_or_else(|| "the Helix server manager is not configured".to_owned())
                .and_then(|native| native.set_game_port_policy(policy)),
            BrokerRequest::SetServerNetworkExposure {
                instance_id,
                enabled,
            } => self.set_server_network_exposure(&instance_id, enabled),
            BrokerRequest::ReleaseAmpRouterForward { port, confirmation } => {
                self.release_amp_router_forward(port, &confirmation)
            }
            BrokerRequest::CreateFirewallRule { rule } => {
                self.firewall_mutation(|network| network.create_rule(rule))
            }
            BrokerRequest::DeleteFirewallRule { rule_id } => {
                self.firewall_mutation(|network| network.delete_rule(&rule_id))
            }
            BrokerRequest::RestoreFirewallRule { rule_id } => {
                self.firewall_mutation(|network| network.restore_rule(&rule_id))
            }
            BrokerRequest::EnableFirewall {
                ssh_port,
                confirmation,
            } => self.firewall_mutation(|network| network.enable_ufw(ssh_port, &confirmation)),
            BrokerRequest::SystemPackageInventory {} => self.package_inventory(),
            BrokerRequest::RefreshSystemPackageLists {} => self.start_package_refresh_job(),
            BrokerRequest::ApplySystemPackageUpdates {
                packages,
                confirmation,
                disruption_acknowledged,
            } => self.start_package_apply_job(packages, confirmation, disruption_acknowledged),
            BrokerRequest::CheckHelixUpdate {} => Ok(self.helix_update.status(true)),
            BrokerRequest::ApplyHelixUpdate {
                target_tag,
                confirmation,
                disruption_acknowledged,
            } => self.start_helix_update_job(target_tag, confirmation, disruption_acknowledged),
            BrokerRequest::HookInventory {} => self.hook_inventory(),
            BrokerRequest::HookInstallPreflight { hook_id } => {
                self.hook_installer.preflight(&hook_id)
            }
            BrokerRequest::InstallHook {
                hook_id,
                confirmation,
                repository_change_acknowledged,
            } => self.start_hook_install_job(hook_id, confirmation, repository_change_acknowledged),
            BrokerRequest::ManageHookService { hook_id, action } => {
                self.manage_hook_service(&hook_id, action)
            }
            BrokerRequest::DockerInventory {} => {
                self.host_control().and_then(|host| host.docker_inventory())
            }
            BrokerRequest::DockerCleanupStatus {} => self.docker_cleanup_status(),
            BrokerRequest::StartDockerCleanup { retention_hours } => {
                self.start_docker_cleanup_job(retention_hours, "manual")
            }
            BrokerRequest::SetRecurringDockerCleanup { schedule } => {
                self.set_docker_cleanup_schedule(schedule)
            }
            BrokerRequest::DeleteRecurringDockerCleanup {} => self.delete_docker_cleanup_schedule(),
            BrokerRequest::ExecuteRecurringDockerCleanup { schedule_id } => self
                .host_control()
                .and_then(|host| host.verify_recurring_docker_cleanup_trigger(&schedule_id))
                .and_then(|retention_hours| {
                    self.start_docker_cleanup_job(retention_hours, "scheduled")
                }),
            BrokerRequest::DockerContainerAction {
                name,
                action,
                confirmation,
            } => self.docker_container_action(&name, action, &confirmation),
            BrokerRequest::HomarrWidgetCatalog {} => self
                .host_control()
                .and_then(|host| host.homarr_widget_catalog()),
            BrokerRequest::SecurityInventory {} => self.security_inventory(),
            BrokerRequest::SetSecurityControl {
                id,
                enabled,
                confirmation,
            } => self.set_security_control(&id, enabled, &confirmation),
            BrokerRequest::HostIntegrationStatus {} => self.host_integration_status(),
            BrokerRequest::SetHelixStartOnBoot { enabled } => self
                .host_control()
                .and_then(|host| host.set_start_on_boot(enabled)),
            BrokerRequest::HostRebootPreflight {} => self.host_reboot_preflight(),
            BrokerRequest::ScheduleHostReboot {
                confirmation_hostname,
                delay_seconds,
                disruption_acknowledged,
            } => self.schedule_host_reboot(
                &confirmation_hostname,
                delay_seconds,
                disruption_acknowledged,
            ),
            BrokerRequest::CancelHostReboot { operation_id } => {
                self.cancel_host_reboot(&operation_id)
            }
            BrokerRequest::SetRecurringHostReboot { schedule } => self
                .host_control()
                .and_then(|host| host.set_recurring_reboot(schedule)),
            BrokerRequest::DeleteRecurringHostReboot {
                confirmation_hostname,
            } => self
                .host_control()
                .and_then(|host| host.delete_recurring_reboot(&confirmation_hostname)),
            BrokerRequest::ExecuteRecurringHostReboot { schedule_id } => {
                self.execute_recurring_host_reboot(&schedule_id)
            }
            BrokerRequest::ListDirectory {
                path,
                cursor,
                limit,
            } => self
                .files
                .list(&path, cursor.as_deref(), limit)
                .and_then(to_value),
            BrokerRequest::ServerCapabilities { instance_id } => {
                if instance_id.starts_with("helix:") {
                    self.native_manager(&instance_id)
                        .and_then(|native| native.api_capabilities(&instance_id))
                } else {
                    self.list_servers().and_then(|inventory| {
                    let server = inventory.as_array().and_then(|servers| servers.iter().find(|s| s["id"] == instance_id))
                        .ok_or_else(|| "the selected server no longer exists".to_owned())?;
                    Ok(json!({"instance_id": instance_id, "manager": server["manager"],
                        "actions": ["start", "stop", "restart", "update", "backup"],
                        "files": false, "console_commands": false, "kill": false,
                        "reason": "This imported server belongs to AMP. Use its panel for files, console and force-stop, or migrate a stopped copy to Helix."}))
                    })
                }
            }
            BrokerRequest::ServerFiles {
                instance_id,
                request,
            } => self
                .native_manager(&instance_id)
                .and_then(|native| native.api_files(&instance_id, request)),
            BrokerRequest::ServerBackupDownload {
                instance_id,
                backup_id,
                request,
            } => self
                .native_manager(&instance_id)
                .and_then(|native| native.api_backup_download(&instance_id, &backup_id, request)),
            BrokerRequest::CreateDirectory { parent, name } => self
                .files
                .create_directory(&parent, &name)
                .and_then(to_value),
            BrokerRequest::CreateFile { parent, name } => {
                self.files.create_file(&parent, &name).and_then(to_value)
            }
            BrokerRequest::ReadText { path } => self.files.read_text(&path).and_then(to_value),
            BrokerRequest::WriteText {
                path,
                content,
                expected_modified_unix_ms,
            } => self
                .files
                .write_text(&path, &content, expected_modified_unix_ms)
                .and_then(to_value),
            BrokerRequest::Rename { path, new_name } => {
                self.files.rename(&path, &new_name).and_then(to_value)
            }
            BrokerRequest::Trash { path } => self.files.trash(&path).and_then(to_value),
            BrokerRequest::BeginFileUpload {
                target,
                name,
                expected_size,
            } => self.begin_file_upload(target, name, expected_size),
            BrokerRequest::WriteFileUploadChunk {
                upload_id,
                purpose,
                offset,
                data_base64,
            } => self.write_file_upload_chunk(&upload_id, purpose, offset, &data_base64),
            BrokerRequest::FinishFileUpload { upload_id, purpose } => {
                self.finish_file_upload(&upload_id, purpose)
            }
            BrokerRequest::AbortFileUpload { upload_id, purpose } => {
                self.abort_file_upload(&upload_id, purpose)
            }
            BrokerRequest::StartStorageAnalysis { path, mode } => {
                self.storage.start_with_mode(&path, mode).and_then(to_value)
            }
            BrokerRequest::StorageAnalysisStatus { job_id } => {
                self.storage.status(&job_id).and_then(to_value)
            }
            BrokerRequest::CancelStorageAnalysis { job_id } => {
                self.storage.cancel(&job_id).and_then(to_value)
            }
            BrokerRequest::ListServers {} => self.list_servers(),
            BrokerRequest::ListTrashedServers {} => self
                .native
                .as_deref()
                .ok_or_else(|| "the Helix server manager is not configured".to_owned())
                .and_then(NativeManager::list_trashed_servers),
            BrokerRequest::TrashNativeServer {
                instance_id,
                confirmation_name,
            } => self
                .native_manager(&instance_id)
                .and_then(|native| native.trash_server(&instance_id, &confirmation_name)),
            BrokerRequest::RestoreTrashedServer { trash_id } => self
                .native
                .as_deref()
                .ok_or_else(|| "the Helix server manager is not configured".to_owned())
                .and_then(|native| native.restore_trashed_server(&trash_id)),
            BrokerRequest::PurgeTrashedServer {
                trash_id,
                confirmation_name,
            } => self.purge_trashed_native_server(&trash_id, &confirmation_name),
            BrokerRequest::ServerInventoryHealth {} => self.server_inventory_health(),
            BrokerRequest::ServerManagerReadiness {} => self.server_manager_readiness(),
            BrokerRequest::ServerTickMetrics { instance_id } => self
                .native_manager(&instance_id)
                .and_then(|native| native.server_tick_metrics(&instance_id)),
            BrokerRequest::ServerPlayerLoad {
                instance_id,
                players,
                duration_seconds,
            } => self.start_player_load(instance_id, players, duration_seconds),
            BrokerRequest::ServerDetail { instance_id } => self
                .native_manager(&instance_id)
                .and_then(|native| native.server_detail(&instance_id)),
            BrokerRequest::ServerLogs { instance_id, lines } => self
                .native_manager(&instance_id)
                .and_then(|native| native.server_logs(&instance_id, lines)),
            BrokerRequest::ServerLogHistory {
                instance_id,
                cursor,
                lines,
            } => self.native_manager(&instance_id).and_then(|native| {
                native.server_log_history(&instance_id, cursor.as_deref(), lines)
            }),
            BrokerRequest::ServerConsole {
                instance_id,
                command,
            } => self
                .native_manager(&instance_id)
                .and_then(|native| native.server_console(&instance_id, &command)),
            BrokerRequest::ServerSettings { instance_id } => self
                .native_manager(&instance_id)
                .and_then(|native| native.server_settings(&instance_id)),
            BrokerRequest::ValheimManage {
                instance_id,
                request,
            } => {
                if request.is_job() {
                    self.start_valheim_manage_job(instance_id, request)
                } else {
                    self.native_manager(&instance_id)
                        .and_then(|native| native.valheim_manage(&instance_id, &request, |_, _| {}))
                }
            }
            BrokerRequest::ServerMarketplaceSearch {
                instance_id,
                query,
                offset,
                limit,
                provider,
                catalog,
            } => self.native_manager(&instance_id).and_then(|native| {
                native.marketplace_search(&instance_id, &query, offset, limit, provider, catalog)
            }),
            BrokerRequest::ServerMarketplaceProject {
                instance_id,
                project_id,
                provider,
            } => self
                .native_manager(&instance_id)
                .and_then(|native| native.marketplace_project(&instance_id, &project_id, provider)),
            BrokerRequest::MinecraftModpackSearch {
                query,
                offset,
                limit,
                provider,
            } => self
                .native
                .as_deref()
                .ok_or_else(|| "the Helix server manager is not configured".to_owned())
                .and_then(|native| {
                    native.minecraft_modpack_search(&query, offset, limit, provider)
                }),
            BrokerRequest::MinecraftModpackProject {
                project_id,
                provider,
            } => self
                .native
                .as_deref()
                .ok_or_else(|| "the Helix server manager is not configured".to_owned())
                .and_then(|native| native.minecraft_modpack_project(&project_id, provider)),
            BrokerRequest::InstallServerMarketplaceContent {
                instance_id,
                project_id,
                version_id,
                provider,
                restart_server,
            } => self.start_marketplace_install_job(
                instance_id,
                project_id,
                version_id,
                provider,
                restart_server,
            ),
            BrokerRequest::UpdateServerSettings {
                instance_id,
                settings,
            } => self.update_minecraft_settings(&instance_id, &settings),
            BrokerRequest::ListBackups { instance_id } => self
                .native_manager(&instance_id)
                .and_then(|native| native.list_backups(&instance_id)),
            BrokerRequest::RestoreBackup {
                instance_id,
                backup_id,
            } => self.start_restore_job(instance_id, backup_id, BackupTask::Restore),
            BrokerRequest::VerifyBackup {
                instance_id,
                backup_id,
            } => self.start_restore_job(instance_id, backup_id, BackupTask::Verify),
            BrokerRequest::TrashBackup {
                instance_id,
                backup_id,
            } => self
                .native_manager(&instance_id)
                .and_then(|native| native.trash_backup(&instance_id, &backup_id)),
            BrokerRequest::RestoreTrashedBackup {
                instance_id,
                trash_id,
            } => self
                .native_manager(&instance_id)
                .and_then(|native| native.restore_trashed_backup(&instance_id, &trash_id)),
            BrokerRequest::SetBackupPolicy {
                instance_id,
                keep_count,
                keep_days,
                trash_days,
                compression,
            } => self.native_manager(&instance_id).and_then(|native| {
                native.set_backup_policy(
                    &instance_id,
                    keep_count,
                    keep_days,
                    trash_days,
                    compression,
                )
            }),
            BrokerRequest::PlayerAnalytics { instance_id, range } => self
                .native_manager(&instance_id)
                .and_then(|native| native.player_analytics(&instance_id, &range)),
            BrokerRequest::SetCustomJvmFlags { instance_id, flags } => self
                .native_manager(&instance_id)
                .and_then(|native| native.set_custom_jvm_flags(&instance_id, flags)),
            BrokerRequest::AddServerPort {
                instance_id,
                port,
                protocol,
                label,
            } => self.native_manager(&instance_id).and_then(|native| {
                native.add_extra_port(
                    &instance_id,
                    helix_privd::ExtraPortSpec {
                        port,
                        protocol,
                        label,
                    },
                )
            }),
            BrokerRequest::RemoveServerPort { instance_id, port } => self
                .native_manager(&instance_id)
                .and_then(|native| native.remove_extra_port(&instance_id, port)),
            BrokerRequest::SetServerAddress {
                instance_id,
                address,
            } => self
                .native_manager(&instance_id)
                .and_then(|native| native.set_custom_address(&instance_id, address.as_deref())),
            BrokerRequest::DeployPendingChanges {
                instance_id,
                options,
            } => self.start_deploy_job(instance_id, options),
            BrokerRequest::PurgeBackupTrashOlderThan { instance_id, days } => self
                .native_manager(&instance_id)
                .and_then(|native| native.purge_backup_trash_older_than(&instance_id, days)),
            BrokerRequest::PruneBackups { instance_id } => self
                .native_manager(&instance_id)
                .and_then(|native| native.prune_backups(&instance_id)),
            BrokerRequest::PurgeBackupTrash {
                instance_id,
                trash_id,
            } => self
                .native_manager(&instance_id)
                .and_then(|native| native.purge_backup_trash(&instance_id, &trash_id)),
            BrokerRequest::ServerAction {
                instance_id,
                action,
            } => self.server_action(&instance_id, action),
            BrokerRequest::TokenCreate { request, pending } => serde_json::from_value(request)
                .map_err(|_| "invalid automated server request".to_owned())
                .and_then(|create| self.start_creation(create, Some(&pending))),
            create @ (BrokerRequest::CreateMinecraft { .. }
            | BrokerRequest::CreateMinecraftModpack { .. }
            | BrokerRequest::CreateVRising { .. }
            | BrokerRequest::CreateValheim { .. }
            | BrokerRequest::CreateTerraria { .. }
            | BrokerRequest::CreatePalworld { .. }
            | BrokerRequest::CreateGame { .. }) => self.start_creation(create, None),
            BrokerRequest::ReviewClientPack { spec } => self.start_import_job(spec, None),
            BrokerRequest::ApplyClientPack { spec } => self.start_import_job(
                helix_privd::ClientPackReview {
                    instance_id: Some(spec.instance_id),
                    source_path: spec.source_path,
                    loader: String::new(),
                    minecraft_version: String::new(),
                    loader_version: String::new(),
                },
                Some(spec.review_id),
            ),
            BrokerRequest::MigrateServerPreflight { source } => self.migrate_preflight(source),
            BrokerRequest::MigrateServer { spec } => self.start_migrate_job(spec),
            BrokerRequest::SetNativeStartOnBoot {
                instance_id,
                enabled,
            } => self
                .native_manager(&instance_id)
                .and_then(|native| native.set_start_on_boot(&instance_id, enabled)),
            BrokerRequest::SetNativeMemory {
                instance_id,
                memory_mb,
            } => self
                .native_manager(&instance_id)
                .and_then(|native| native.set_memory_mb(&instance_id, memory_mb)),
            BrokerRequest::ChangeNativeRuntime { instance_id, spec } => {
                self.start_runtime_job(instance_id, spec)
            }
            BrokerRequest::PreviewModpackUpdate {
                instance_id,
                installed_version_id,
                version_id,
            } => self.start_server_trial(
                instance_id,
                ServerTrial::Modpack {
                    installed_version_id,
                    version_id,
                },
            ),
            BrokerRequest::CloneServerTrial {
                instance_id,
                include_world,
            } => self.start_server_trial(instance_id, ServerTrial::Clone { include_world }),
            BrokerRequest::ServerTransferPreflight {
                instance_id,
                target_id,
                parts,
            } => self
                .native_manager(&instance_id)
                .and_then(|native| native.transfer_preflight(&instance_id, &target_id, &parts)),
            BrokerRequest::TransferServerContent { instance_id, spec } => {
                self.start_transfer_job(instance_id, spec)
            }
            BrokerRequest::SetNativeCpu {
                instance_id,
                cpu_millis,
            } => self
                .native_manager(&instance_id)
                .and_then(|native| native.set_cpu_millis(&instance_id, cpu_millis)),
            BrokerRequest::SetNativeExtraPorts { instance_id, ports } => self
                .native_manager(&instance_id)
                .and_then(|native| native.set_extra_ports(&instance_id, ports)),
            BrokerRequest::SetNativeBrowserListing {
                instance_id,
                list_on_browser,
            } => self.native_manager(&instance_id).and_then(|native| {
                native.set_vrising_browser_listing(&instance_id, list_on_browser)
            }),
            BrokerRequest::ListMinecraftVersions { software } => self
                .native
                .as_deref()
                .ok_or_else(|| "the Helix server manager is not configured".to_owned())
                .and_then(|native| native.list_minecraft_versions(software)),
            BrokerRequest::JobStatus { job_id } => self.job_status(&job_id),
            BrokerRequest::CurseforgeKeyStatus {} => self
                .native
                .as_deref()
                .ok_or_else(|| "the Helix server manager is not configured".to_owned())
                .and_then(NativeManager::curseforge_key_status),
            BrokerRequest::SetCurseforgeApiKey { key } => self
                .native
                .as_deref()
                .ok_or_else(|| "the Helix server manager is not configured".to_owned())
                .and_then(|native| native.set_curseforge_api_key(&key)),
            BrokerRequest::ClearCurseforgeApiKey {} => self
                .native
                .as_deref()
                .ok_or_else(|| "the Helix server manager is not configured".to_owned())
                .and_then(NativeManager::clear_curseforge_api_key),
            BrokerRequest::HubIdentity {} => self
                .hub_manager()
                .and_then(|hub| hub.identity())
                .and_then(to_value),
            BrokerRequest::MachineProbe { machine } => self
                .hub_manager()
                .and_then(|hub| hub.probe(&machine))
                .and_then(to_value),
            BrokerRequest::MachineWake { mac } => self
                .hub_manager()
                .and_then(|hub| hub.wake(&mac))
                .and_then(to_value),
            BrokerRequest::MachinePower { machine, action } => self
                .hub_manager()
                .and_then(|hub| hub.power(&machine, action))
                .and_then(to_value),
            BrokerRequest::MachineTerminalSpec { machine } => self
                .hub_manager()
                .and_then(|hub| hub.terminal_spec(&machine))
                .and_then(to_value),
        };

        match result {
            Ok(value) => BrokerResponse::success(value),
            Err(message) => BrokerResponse::failure(problem_code(&message), message),
        }
    }

    fn list_servers(&self) -> Result<Value, String> {
        let mut servers = if let Some(native) = &self.native {
            native.list_servers()?
        } else {
            Vec::new()
        };
        if let Some(amp) = &self.amp
            && AMP_LIST_GATE.should_try(Instant::now())
        {
            match amp.list_servers() {
                Ok(imported) => {
                    AMP_LIST_GATE.succeeded();
                    servers.extend(imported.servers);
                }
                Err(error) => {
                    if AMP_LIST_GATE.failed(&error, Instant::now()) {
                        eprintln!("AMP compatibility inventory unavailable: {error}");
                    }
                }
            }
        }
        to_value(servers)
    }

    fn server_inventory_health(&self) -> Result<Value, String> {
        let amp = match &self.amp {
            Some(amp) => amp_inventory_health(Some(amp.list_servers())),
            None => amp_inventory_health(None),
        };
        Ok(json!({
            "schema_version": 1,
            "managers": [amp],
            "checked_at_unix_ms": now_unix_ms()
        }))
    }

    fn network_inventory(&self) -> Result<Value, String> {
        let mut mappings = Vec::new();
        let mut errors = Vec::new();
        if let Some(native) = &self.native {
            match native.port_inventory() {
                Ok(servers) => append_game_port_mappings(&mut mappings, servers),
                Err(error) => errors.push(json!({
                    "manager": "helix_native",
                    "message": error
                })),
            }
        }
        if let Some(amp) = &self.amp {
            match amp.list_servers() {
                Ok(inventory) => {
                    if inventory.issue_count > 0 {
                        errors.push(json!({
                            "manager": "amp",
                            "code": "amp_inventory_degraded",
                            "message": "One or more AMP instance records could not be verified.",
                            "unverified_instance_count": inventory.issue_count
                        }));
                    }
                    append_game_port_mappings(&mut mappings, inventory.servers);
                }
                Err(error) => errors.push(json!({
                    "manager": "amp",
                    "code": "amp_inventory_unavailable",
                    "message": error
                })),
            }
        }
        let mut inventory = self.network.inventory(&mappings)?;
        inventory
            .as_object_mut()
            .ok_or_else(|| "network inventory response was invalid".to_owned())?
            .insert(
                "game_port_inventory_errors".to_owned(),
                Value::Array(errors),
            );
        Ok(inventory)
    }

    fn globe_snapshot(&self) -> Result<Value, String> {
        let mut mappings = Vec::new();
        if let Some(native) = &self.native
            && let Ok(servers) = native.port_inventory()
        {
            append_game_port_mappings(&mut mappings, servers);
        }
        if let Some(amp) = &self.amp
            && let Ok(inventory) = amp.list_servers()
        {
            append_game_port_mappings(&mut mappings, inventory.servers);
        }
        self.network.globe_snapshot(&mappings)
    }

    fn amp_occupied_ports(&self) -> HashSet<u16> {
        self.amp
            .as_ref()
            .map(|amp| amp.occupied_ports())
            .unwrap_or_default()
    }

    fn explain_amp_claimed_port(&self, port: u16) -> Option<String> {
        let amp = self.amp.as_ref()?;
        amp.occupied_ports()
            .contains(&port)
            .then(|| amp.explain_claimed_port(port))
    }

    fn release_amp_router_forward(&self, port: u16, confirmation: &str) -> Result<Value, String> {
        self.network.release_stale_amp_router_forward(
            port,
            confirmation,
            &self.amp_occupied_ports(),
        )
    }

    fn set_server_network_exposure(
        &self,
        instance_id: &str,
        enabled: bool,
    ) -> Result<Value, String> {
        let native = self
            .native
            .as_deref()
            .ok_or_else(|| "the Helix server manager is not configured".to_owned())?;
        let server = native
            .port_inventory()?
            .into_iter()
            .find(|server| server.id == instance_id)
            .ok_or_else(|| "the Helix-owned server does not exist".to_owned())?;
        let port = server
            .game_port
            .ok_or_else(|| "the server does not report a game port".to_owned())?;
        if enabled && native.is_loopback_only(instance_id)? {
            return Err("A loopback-only server cannot be exposed to the network".to_owned());
        }
        if enabled && let Some(error) = self.explain_amp_claimed_port(port) {
            return Err(error);
        }
        self.network.set_server_exposure(
            &game_port_mapping_from_server(&server, port),
            enabled,
            &self.amp_occupied_ports(),
        )
    }

    fn update_minecraft_settings(
        &self,
        instance_id: &str,
        settings: &MinecraftSettingsPatch,
    ) -> Result<Value, String> {
        let native = self.native_manager(instance_id)?;
        let mut result = native.update_server_settings(instance_id, settings)?;
        let previous_port = result
            .get("previous_game_port")
            .and_then(Value::as_u64)
            .and_then(|port| u16::try_from(port).ok());
        let republished = result
            .get("container_republished")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        if republished && let Some(old_port) = previous_port {
            match self.drop_owned_server_exposure(instance_id, old_port) {
                Ok(true) => {
                    result["public_access_cleared"] = json!(true);
                    result["exposure_note"] =
                        json!("Public access Helix had on the old port was removed.");
                }
                Ok(false) => {}
                Err(error) => {
                    result["exposure_warning"] = json!(error);
                }
            }
        }
        Ok(result)
    }

    fn drop_owned_server_exposure(&self, instance_id: &str, port: u16) -> Result<bool, String> {
        let native = self.native_manager(instance_id)?;
        let server = native
            .port_inventory()?
            .into_iter()
            .find(|server| server.id == instance_id)
            .ok_or_else(|| "the Helix-owned server does not exist".to_owned())?;
        self.network
            .drop_server_exposure_if_present(&game_port_mapping_from_server(&server, port))
    }

    fn purge_trashed_native_server(
        &self,
        trash_id: &str,
        confirmation_name: &str,
    ) -> Result<Value, String> {
        let native = self
            .native
            .as_deref()
            .ok_or_else(|| "the Helix server manager is not configured".to_owned())?;
        let mut result = native.purge_trashed_server(trash_id, confirmation_name)?;
        let Some(instance_id) = result
            .get("instance_id")
            .and_then(Value::as_str)
            .map(str::to_owned)
        else {
            return Ok(result);
        };
        match self.network.drop_exposure_for_instance(&instance_id) {
            Ok(true) => {
                result["public_access_cleared"] = json!(true);
            }
            Ok(false) => {}
            Err(error) => {
                result["exposure_warning"] = json!(error);
            }
        }
        Ok(result)
    }

    fn apply_creation_exposure(
        &self,
        mut value: Value,
        server_name: &str,
        requested: ServerNetworkExposure,
    ) -> Value {
        let Some(instance_id) = value
            .get("instance_id")
            .and_then(Value::as_str)
            .map(str::to_owned)
        else {
            return value;
        };
        let Some(port) = value
            .get("game_port")
            .and_then(Value::as_u64)
            .and_then(|port| u16::try_from(port).ok())
        else {
            return value;
        };
        let mut network = if requested == ServerNetworkExposure::Public {
            if let Some(error) = self.explain_amp_claimed_port(port) {
                json!({
                    "enabled": false,
                    "state": "needs_attention",
                    "server_created": true,
                    "error": error,
                    "note": "The server is online, but host firewall setup needs attention. Review Network or retry from the server's Join section. Router settings were not changed."
                })
            } else {
                self.network
                    .set_server_exposure(
                        &game_port_mapping_from_create(instance_id, server_name, port, &value),
                        true,
                        &self.amp_occupied_ports(),
                    )
                    .unwrap_or_else(|error| {
                        json!({
                            "enabled": false,
                            "state": "needs_attention",
                            "server_created": true,
                            "error": error,
                            "note": "The server is online, but host firewall setup needs attention. Review Network or retry from the server's Join section. Router settings were not changed."
                        })
                    })
            }
        } else if requested == ServerNetworkExposure::Loopback {
            json!({
                "enabled": false,
                "state": "loopback",
                "note": "Only clients on the Docker host can use the published port."
            })
        } else {
            json!({
                "enabled": false,
                "state": "private",
                "note": "The server was created for LAN or private-network access."
            })
        };
        network["private_ipv4"] = if requested == ServerNetworkExposure::Loopback {
            json!("127.0.0.1")
        } else {
            json!(network::detect_private_ipv4())
        };
        network["router_changed"] = json!(false);
        if let Some(object) = value.as_object_mut() {
            object.insert("network_exposure".to_owned(), network);
        }
        value
    }

    fn hook_inventory(&self) -> Result<Value, String> {
        let host = self.host_control()?;
        let amp = self.amp.as_deref();
        thread::scope(|scope| {
            let host_hooks = scope.spawn(|| host.hook_inventory());
            let amp_card = scope.spawn(|| amp_hook_card(amp));
            let docker = scope.spawn(|| host.docker_inventory_listing());
            let mut host_inventory = host_hooks.join().expect("host hook inventory")?;
            let hooks = host_inventory
                .get_mut("hooks")
                .and_then(Value::as_array_mut)
                .ok_or_else(|| "host hook inventory was invalid".to_owned())?;
            hooks.push(amp_card.join().expect("amp hook card"));
            match docker.join().expect("docker hook listing") {
                Ok(docker) => push_docker_hook_cards(hooks, docker),
                Err(error) => push_unavailable_docker_hook_cards(hooks, error),
            }
            Ok(host_inventory)
        })
    }

    fn docker_container_action(
        &self,
        name: &str,
        action: DockerContainerActionKind,
        confirmation: &str,
    ) -> Result<Value, String> {
        let _power_gate = self
            .power_gate
            .lock()
            .map_err(|_| "host power coordination failed".to_owned())?;
        if let Some(host) = self.host.as_deref()
            && host.reboot_pending()?
        {
            return Err(
                "a host reboot is scheduled; Docker changes are temporarily unavailable".to_owned(),
            );
        }
        self.host_control()?
            .docker_container_action(name, action, confirmation)
    }

    fn security_inventory(&self) -> Result<Value, String> {
        security::inventory(self.host_control()?, &self.network, self.native.as_deref())
    }

    fn set_security_control(
        &self,
        id: &str,
        enabled: bool,
        confirmation: &str,
    ) -> Result<Value, String> {
        let _power_gate = self
            .power_gate
            .lock()
            .map_err(|_| "host power coordination failed".to_owned())?;
        if let Some(host) = self.host.as_deref()
            && host.reboot_pending()?
        {
            return Err(
                "a host reboot is scheduled; security changes are temporarily unavailable"
                    .to_owned(),
            );
        }
        security::set_control(
            self.host_control()?,
            self.native.as_deref(),
            id,
            enabled,
            confirmation,
        )
    }

    fn manage_hook_service(
        &self,
        hook_id: &str,
        action: HookServiceAction,
    ) -> Result<Value, String> {
        let _power_gate = self
            .power_gate
            .lock()
            .map_err(|_| "host power coordination failed".to_owned())?;
        if let Some(host) = self.host.as_deref()
            && host.reboot_pending()?
        {
            return Err(
                "a host reboot is scheduled; hook changes are temporarily unavailable".to_owned(),
            );
        }
        self.host_control()?.manage_hook_service(hook_id, action)
    }

    fn firewall_mutation(
        &self,
        operation: impl FnOnce(&NetworkManager) -> Result<Value, String>,
    ) -> Result<Value, String> {
        let _power_gate = self
            .power_gate
            .lock()
            .map_err(|_| "host power coordination failed".to_owned())?;
        if let Some(host) = self.host.as_deref()
            && host.reboot_pending()?
        {
            return Err(
                "a host reboot is scheduled; firewall changes are temporarily unavailable"
                    .to_owned(),
            );
        }
        operation(&self.network)
    }

    fn host_integration_status(&self) -> Result<Value, String> {
        let mut status = self.host_control()?.status()?;
        let preflight = self.host_reboot_preflight()?;
        status
            .as_object_mut()
            .ok_or_else(|| "host integration status was invalid".to_owned())?
            .insert("reboot_preflight".to_owned(), preflight);
        Ok(status)
    }

    fn host_reboot_preflight(&self) -> Result<Value, String> {
        let mut blockers = Vec::new();
        let mut active_servers = Vec::new();
        let mut active_server_count = 0_u64;
        let mut active_players = 0_u64;
        let mut unverified_server_count = 0_u64;
        let mut unverified_servers = Vec::new();

        if let Some(native) = &self.native {
            match native.player_inventory() {
                Ok(servers) => collect_active_players(
                    servers,
                    "helix_native",
                    &mut active_players,
                    &mut active_server_count,
                    &mut active_servers,
                    &mut unverified_server_count,
                    &mut unverified_servers,
                ),
                Err(_) => blockers.push(json!({
                    "code": "native_player_status_unavailable",
                    "message": "Helix could not verify native Minecraft player activity."
                })),
            }
        }
        if let Some(amp) = &self.amp {
            match amp.list_servers() {
                Ok(inventory) => {
                    collect_amp_inventory_issues(
                        inventory.issue_count,
                        inventory.issues,
                        &mut unverified_server_count,
                        &mut unverified_servers,
                    );
                    collect_active_players(
                        inventory.servers,
                        "amp_import",
                        &mut active_players,
                        &mut active_server_count,
                        &mut active_servers,
                        &mut unverified_server_count,
                        &mut unverified_servers,
                    );
                }
                Err(_) => blockers.push(json!({
                    "code": "amp_player_status_unavailable",
                    "message": "Helix could not verify AMP player activity."
                })),
            }
        }

        let jobs = self
            .jobs
            .lock()
            .map_err(|_| "job registry failed".to_owned())?;
        let mut active_jobs_total = 0_u64;
        let mut active_jobs = Vec::new();
        for job in jobs
            .values()
            .filter(|job| matches!(job.status, JobState::Queued | JobState::Running))
        {
            active_jobs_total = active_jobs_total.saturating_add(1);
            if active_jobs.len() < 32 {
                active_jobs.push(json!({
                    "job_id": job.id,
                    "kind": job.kind,
                    "status": job.status,
                    "stage": job.stage
                }));
            }
        }
        drop(jobs);
        append_player_status_blockers(&mut blockers, active_players, unverified_server_count);
        if active_jobs_total > 0 {
            blockers.push(json!({
                "code": "jobs_running",
                "message": "One or more Helix server jobs are still running."
            }));
        }

        Ok(json!({
            "schema_version": 1,
            "can_schedule": blockers.is_empty(),
            "active_players": active_players,
            "active_server_count": active_server_count,
            "active_servers": active_servers,
            "active_servers_truncated": active_server_count > 32,
            "unverified_server_count": unverified_server_count,
            "unverified_servers": unverified_servers,
            "unverified_servers_truncated": unverified_server_count > 32,
            "active_jobs_total": active_jobs_total,
            "active_jobs": active_jobs,
            "blockers": blockers,
            "checked_at_unix_ms": now_unix_ms()
        }))
    }

    fn schedule_host_reboot(
        &self,
        confirmation_hostname: &str,
        delay_seconds: u16,
        disruption_acknowledged: bool,
    ) -> Result<Value, String> {
        let _power_gate = self
            .power_gate
            .lock()
            .map_err(|_| "host power coordination failed".to_owned())?;
        let preflight = self.host_reboot_preflight()?;
        if preflight["can_schedule"] != true
            && !(delay_seconds == 0 && only_player_counts_unverified(&preflight))
        {
            return Err("host reboot preflight is blocked by active players, running jobs, or unavailable player status".to_owned());
        }
        let mut scheduled = self.host_control()?.schedule_reboot(
            confirmation_hostname,
            delay_seconds,
            disruption_acknowledged,
        )?;
        scheduled
            .as_object_mut()
            .ok_or_else(|| "host reboot result was invalid".to_owned())?
            .insert("preflight".to_owned(), preflight);
        Ok(scheduled)
    }

    fn cancel_host_reboot(&self, operation_id: &str) -> Result<Value, String> {
        let _power_gate = self
            .power_gate
            .lock()
            .map_err(|_| "host power coordination failed".to_owned())?;
        self.host_control()?.cancel_reboot(operation_id)
    }

    fn execute_recurring_host_reboot(&self, schedule_id: &str) -> Result<Value, String> {
        let _power_gate = self
            .power_gate
            .lock()
            .map_err(|_| "host power coordination failed".to_owned())?;
        let hostname = self.host_control()?.verify_recurring_trigger(schedule_id)?;
        let preflight = self.host_reboot_preflight()?;
        if preflight["can_schedule"] != true {
            return Err(
                "the recurring reboot was skipped because active players, running jobs, or unavailable player status blocked the live safety check"
                    .to_owned(),
            );
        }
        let mut scheduled = self.host_control()?.schedule_reboot(&hostname, 30, true)?;
        let result = scheduled
            .as_object_mut()
            .ok_or_else(|| "host reboot result was invalid".to_owned())?;
        result.insert("preflight".to_owned(), preflight);
        result.insert("recurring_trigger".to_owned(), Value::Bool(true));
        result.insert(
            "schedule_id".to_owned(),
            Value::String(schedule_id.to_owned()),
        );
        Ok(scheduled)
    }

    fn host_control(&self) -> Result<&HostControl, String> {
        self.host
            .as_deref()
            .ok_or_else(|| "host control is not configured".to_owned())
    }

    fn begin_file_upload(
        &self,
        target: FileUploadTarget,
        name: String,
        expected_size: u64,
    ) -> Result<Value, String> {
        match target {
            FileUploadTarget::Directory { parent } => self
                .files
                .begin_upload(&parent, &name, expected_size)
                .and_then(to_value),
            FileUploadTarget::TokenJar { owner } => self
                .native
                .as_deref()
                .ok_or_else(|| "the Helix server manager is not configured".to_owned())
                .and_then(|native| {
                    native.begin_scoped_upload(
                        &owner,
                        &name,
                        expected_size,
                        FileUploadPurpose::CustomJar,
                    )
                })
                .and_then(to_value),
            FileUploadTarget::ClientPack { owner } => self
                .native
                .as_deref()
                .ok_or_else(|| "the Helix server manager is not configured".to_owned())
                .and_then(|native| {
                    native.begin_scoped_upload(
                        &owner,
                        &name,
                        expected_size,
                        FileUploadPurpose::ClientPack,
                    )
                })
                .and_then(to_value),
            FileUploadTarget::CustomJar => self
                .native
                .as_deref()
                .ok_or_else(|| "the Helix server manager is not configured".to_owned())
                .and_then(|native| native.begin_custom_jar_upload(&name, expected_size))
                .and_then(to_value),
        }
    }

    fn write_file_upload_chunk(
        &self,
        upload_id: &str,
        purpose: FileUploadPurpose,
        offset: u64,
        data_base64: &str,
    ) -> Result<Value, String> {
        match purpose {
            FileUploadPurpose::Storage => self
                .files
                .write_upload_chunk(upload_id, purpose, offset, data_base64)
                .and_then(to_value),
            FileUploadPurpose::CustomJar | FileUploadPurpose::ClientPack => self
                .native
                .as_deref()
                .ok_or_else(|| "the Helix server manager is not configured".to_owned())
                .and_then(|native| {
                    native.write_import_chunk(upload_id, purpose, offset, data_base64)
                })
                .and_then(to_value),
        }
    }

    fn finish_file_upload(
        &self,
        upload_id: &str,
        purpose: FileUploadPurpose,
    ) -> Result<Value, String> {
        match purpose {
            FileUploadPurpose::Storage => self
                .files
                .finish_upload(upload_id, purpose)
                .and_then(to_value),
            FileUploadPurpose::CustomJar | FileUploadPurpose::ClientPack => self
                .native
                .as_deref()
                .ok_or_else(|| "the Helix server manager is not configured".to_owned())
                .and_then(|native| native.finish_import_upload(upload_id, purpose))
                .and_then(to_value),
        }
    }

    fn abort_file_upload(
        &self,
        upload_id: &str,
        purpose: FileUploadPurpose,
    ) -> Result<Value, String> {
        match purpose {
            FileUploadPurpose::Storage => self.files.abort_upload(upload_id, purpose),
            FileUploadPurpose::CustomJar | FileUploadPurpose::ClientPack => self
                .native
                .as_deref()
                .ok_or_else(|| "the Helix server manager is not configured".to_owned())
                .and_then(|native| native.abort_import_upload(upload_id, purpose)),
        }
    }

    fn server_manager_readiness(&self) -> Result<Value, String> {
        match &self.native {
            Some(native) => native.readiness(),
            None => Ok(json!({
                "schema_version": 1,
                "availability": "unavailable",
                "manager": "helix",
                "blockers": ["native_manager_not_configured"],
                "collected_at_unix_ms": now_unix_ms()
            })),
        }
    }

    fn native_manager(&self, instance_id: &str) -> Result<&NativeManager, String> {
        if !instance_id.starts_with("helix:") {
            return Err("deep management is available only for Helix-owned servers; this server remains separate in AMP".to_owned());
        }
        self.native
            .as_deref()
            .ok_or_else(|| "the Helix server manager is not configured".to_owned())
    }

    fn hub_manager(&self) -> Result<&Hub, String> {
        self.hub
            .as_deref()
            .ok_or_else(|| "the machine hub is not configured on this host".to_owned())
    }

    fn server_action(
        self: &Arc<Self>,
        instance_id: &str,
        action: helix_privd::ServerAction,
    ) -> Result<Value, String> {
        if instance_id.starts_with("helix:") {
            return self.start_server_action_job(instance_id.to_owned(), action);
        }
        if instance_id.starts_with("amp:") {
            let _power_gate = self
                .power_gate
                .lock()
                .map_err(|_| "host power coordination failed".to_owned())?;
            if let Some(host) = self.host.as_deref()
                && host.reboot_pending()?
            {
                return Err(
                    "a host reboot is scheduled; AMP server actions are temporarily unavailable"
                        .to_owned(),
                );
            }
            return self
                .amp
                .as_ref()
                .ok_or_else(|| "the AMP compatibility adapter is not configured".to_owned())?
                .server_action(instance_id, action);
        }
        Err("the server manager identifier is invalid".to_owned())
    }

    fn start_hook_install_job(
        self: &Arc<Self>,
        hook_id: String,
        confirmation: String,
        repository_change_acknowledged: bool,
    ) -> Result<Value, String> {
        let plan = self.hook_installer.preflight(&hook_id)?;
        if plan["install_available"] != true {
            return Err("this hook is not ready for a one-click install on this host".to_owned());
        }
        let reuse_key = format!("hook:install:{hook_id}");
        let (job_id, reused) =
            self.queue_job("hook_install", Some("system:packages"), Some(&reuse_key))?;
        if reused {
            return Ok(json!({"job_id": job_id, "reused": true}));
        }
        let context = Arc::clone(self);
        let worker_job_id = job_id.clone();
        let spawn = thread::Builder::new()
            .name(format!("hook-install-{}", &job_id[..8]))
            .spawn(move || {
                context.update_job(&worker_job_id, |job| {
                    job.status = JobState::Running;
                    job.stage = "Installing from the verified official repository".to_owned();
                    job.progress_percent = 12;
                });
                let result = context.hook_installer.install(
                    &hook_id,
                    &confirmation,
                    repository_change_acknowledged,
                    &|stage, percent| {
                        context.update_job(&worker_job_id, |job| {
                            job.stage = stage.to_owned();
                            job.progress_percent = percent;
                        });
                    },
                );
                context.finish_job(
                    &worker_job_id,
                    result,
                    "Hook installed and service verified",
                );
            });
        if let Err(error) = spawn {
            self.update_job(&job_id, |job| {
                job.status = JobState::Failed;
                job.stage = "Failed".to_owned();
                job.error = Some(format!(
                    "could not start the hook installer worker: {error}"
                ));
            });
            return Err("could not start the hook installer worker".to_owned());
        }
        Ok(json!({"job_id": job_id, "reused": false}))
    }

    fn docker_cleanup_status(&self) -> Result<Value, String> {
        let mut status = self.host_control()?.docker_cleanup_status()?;
        let active_job = self
            .jobs
            .lock()
            .map_err(|_| "job registry failed".to_owned())?
            .values()
            .find(|job| {
                job.kind == "docker_cleanup"
                    && matches!(job.status, JobState::Queued | JobState::Running)
            })
            .map(to_value)
            .transpose()?;
        status["active_job"] = active_job.unwrap_or(Value::Null);
        Ok(status)
    }

    fn start_docker_cleanup_job(
        self: &Arc<Self>,
        retention_hours: u16,
        trigger: &str,
    ) -> Result<Value, String> {
        if !(24..=8_760).contains(&retention_hours) {
            return Err(
                "Docker cleanup retention must be between 24 hours and one year".to_owned(),
            );
        }
        if !matches!(trigger, "manual" | "scheduled") {
            return Err("Docker cleanup trigger is invalid".to_owned());
        }
        let reuse_key = format!("{trigger}:{retention_hours}");
        let (job_id, reused) =
            self.queue_job("docker_cleanup", Some("docker:cleanup"), Some(&reuse_key))?;
        if reused {
            return Ok(json!({"job_id": job_id, "reused": true}));
        }
        let context = Arc::clone(self);
        let worker_job_id = job_id.clone();
        let trigger = trigger.to_owned();
        if thread::Builder::new()
            .name(format!("docker-cleanup-{}", &job_id[..8]))
            .spawn(move || {
                context.update_job(&worker_job_id, |job| {
                    job.status = JobState::Running;
                    job.stage = "Measuring Docker storage".to_owned();
                    job.progress_percent = 5;
                });
                context.update_job(&worker_job_id, |job| {
                    job.stage = "Removing old safe-to-rebuild Docker data".to_owned();
                    job.progress_percent = 15;
                });
                let result = context
                    .host_control()
                    .and_then(|host| host.run_safe_docker_cleanup(retention_hours, &trigger));
                context.finish_job(
                    &worker_job_id,
                    result,
                    "Docker cleanup finished and storage was measured again",
                );
            })
            .is_err()
        {
            self.finish_job(
                &job_id,
                Err("could not start the Docker cleanup worker".to_owned()),
                "",
            );
            return Err("could not start the Docker cleanup worker".to_owned());
        }
        Ok(json!({"job_id": job_id, "reused": false}))
    }

    fn set_docker_cleanup_schedule(
        &self,
        schedule: helix_privd::DockerCleanupScheduleSpec,
    ) -> Result<Value, String> {
        let _power_gate = self
            .power_gate
            .lock()
            .map_err(|_| "host power coordination failed".to_owned())?;
        if self.host_control()?.reboot_pending()? {
            return Err(
                "a host reboot is scheduled; the Docker cleanup schedule cannot change yet"
                    .to_owned(),
            );
        }
        self.host_control()?.set_recurring_docker_cleanup(schedule)
    }

    fn delete_docker_cleanup_schedule(&self) -> Result<Value, String> {
        let _power_gate = self
            .power_gate
            .lock()
            .map_err(|_| "host power coordination failed".to_owned())?;
        if self.host_control()?.reboot_pending()? {
            return Err(
                "a host reboot is scheduled; the Docker cleanup schedule cannot change yet"
                    .to_owned(),
            );
        }
        self.host_control()?.delete_recurring_docker_cleanup()
    }

    fn start_package_refresh_job(self: &Arc<Self>) -> Result<Value, String> {
        let (job_id, reused) = self.queue_job(
            "system_package_lists_refresh",
            Some("system:packages"),
            Some("refresh"),
        )?;
        if reused {
            return Ok(json!({"job_id": job_id, "reused": true}));
        }
        let context = Arc::clone(self);
        let worker_job_id = job_id.clone();
        if thread::Builder::new()
            .name(format!("package-refresh-{}", &job_id[..8]))
            .spawn(move || {
                context.update_job(&worker_job_id, |job| {
                    job.status = JobState::Running;
                    job.stage = "Checking signed Linux package sources".to_owned();
                    job.progress_percent = 10;
                });
                let progress_context = Arc::clone(&context);
                let worker_job_id_for_progress = worker_job_id.clone();
                let result = context.packages.refresh_lists(&|stage, percent| {
                    progress_context.update_job(&worker_job_id_for_progress, |job| {
                        job.stage = stage.to_owned();
                        job.progress_percent = percent;
                    });
                });
                context.finish_job(
                    &worker_job_id,
                    result,
                    "Package lists updated. Nothing was installed.",
                );
            })
            .is_err()
        {
            self.finish_job(
                &job_id,
                Err("could not start the package-list refresh job".to_owned()),
                "",
            );
            return Err("could not start the package-list refresh job".to_owned());
        }
        Ok(json!({"job_id": job_id, "reused": false}))
    }

    fn start_package_apply_job(
        self: &Arc<Self>,
        packages: Vec<PackageUpdateCandidate>,
        confirmation: String,
        disruption_acknowledged: bool,
    ) -> Result<Value, String> {
        let (job_id, _) = self.queue_job("system_package_apply", Some("system:packages"), None)?;
        let context = Arc::clone(self);
        let worker_job_id = job_id.clone();
        if thread::Builder::new()
            .name(format!("package-apply-{}", &job_id[..8]))
            .spawn(move || {
                context.update_job(&worker_job_id, |job| {
                    job.status = JobState::Running;
                    job.stage = "Checking the selected versions and disk space".to_owned();
                    job.progress_percent = 5;
                });
                let progress_context = Arc::clone(&context);
                let worker_job_id_for_progress = worker_job_id.clone();
                let result = context.packages.apply_updates(
                    &packages,
                    &confirmation,
                    disruption_acknowledged,
                    &|stage, percent| {
                        progress_context.update_job(&worker_job_id_for_progress, |job| {
                            job.stage = stage.to_owned();
                            job.progress_percent = percent;
                        });
                    },
                );
                context.finish_job(
                    &worker_job_id,
                    result,
                    "Selected packages installed and verified",
                );
            })
            .is_err()
        {
            self.finish_job(
                &job_id,
                Err("could not start the package update job".to_owned()),
                "",
            );
            return Err("could not start the package update job".to_owned());
        }
        Ok(json!({"job_id": job_id, "reused": false}))
    }

    fn package_inventory(&self) -> Result<Value, String> {
        let mut inventory = self.packages.inventory()?;
        inventory["helix_self_update"] = self.helix_update.status(false);
        Ok(inventory)
    }

    fn start_helix_update_job(
        self: &Arc<Self>,
        target_tag: String,
        confirmation: String,
        disruption_acknowledged: bool,
    ) -> Result<Value, String> {
        let (job_id, _) = self.queue_job("helix_release_apply", Some("system:packages"), None)?;
        let context = Arc::clone(self);
        let worker_job_id = job_id.clone();
        if thread::Builder::new()
            .name(format!("helix-update-{}", &job_id[..8]))
            .spawn(move || {
                context.update_job(&worker_job_id, |job| {
                    job.status = JobState::Running;
                    job.stage = "Checking the GitHub release".to_owned();
                    job.progress_percent = 5;
                });
                let worker_job_id_for_progress = worker_job_id.clone();
                let progress_context = Arc::clone(&context);
                let result = context.helix_update.apply(
                    &target_tag,
                    &confirmation,
                    disruption_acknowledged,
                    &|stage, percent| {
                        progress_context.update_job(&worker_job_id_for_progress, |job| {
                            job.stage = stage.to_owned();
                            job.progress_percent = percent;
                        });
                    },
                );
                context.finish_job(
                    &worker_job_id,
                    result,
                    "Helix staged the release and is restarting the dashboard",
                );
            })
            .is_err()
        {
            self.finish_job(
                &job_id,
                Err("could not start the Helix update job".to_owned()),
                "",
            );
            return Err("could not start the Helix update job".to_owned());
        }
        Ok(json!({"job_id": job_id, "reused": false}))
    }

    fn start_valheim_manage_job(
        self: &Arc<Self>,
        instance_id: String,
        request: helix_privd::valheim_config::ValheimRequest,
    ) -> Result<Value, String> {
        self.native_manager(&instance_id)?;
        let native = Arc::clone(self.native.as_ref().ok_or("Server manager unavailable")?);
        let reuse = serde_json::to_string(&request).map_err(|e| e.to_string())?;
        let (job_id, reused) = self.queue_job(
            "valheim_manage",
            Some(&format!("server:{instance_id}")),
            Some(&reuse),
        )?;
        if reused {
            return Ok(json!({"job_id": job_id, "reused": true}));
        }
        let context = Arc::clone(self);
        let worker_id = job_id.clone();
        if thread::Builder::new()
            .name(format!("valheim-{}", &job_id[..8]))
            .spawn(move || {
                let result = native.valheim_manage(&instance_id, &request, |stage, percent| {
                    context.update_job(&worker_id, |job| {
                        job.status = JobState::Running;
                        job.stage = stage.into();
                        job.progress_percent = percent;
                    });
                });
                context.finish_job(
                    &worker_id,
                    result,
                    if request.changes_files() {
                        "Valheim changes saved; start the server when ready"
                    } else {
                        "Mod update check complete"
                    },
                );
            })
            .is_err()
        {
            self.finish_job(&job_id, Err("Could not start Valheim job".into()), "");
            return Err("Could not start Valheim job".into());
        }
        Ok(json!({"job_id": job_id, "reused": false}))
    }

    fn start_runtime_job(
        self: &Arc<Self>,
        instance_id: String,
        spec: helix_privd::NativeRuntimeChangeSpec,
    ) -> Result<Value, String> {
        self.native_manager(&instance_id)?;
        let native = Arc::clone(
            self.native
                .as_ref()
                .ok_or("Server manager is unavailable")?,
        );
        let reuse_key = serde_json::to_string(&spec).map_err(|e| e.to_string())?;
        let (job_id, reused) = self.queue_job(
            "server_runtime",
            Some(&format!("server:{instance_id}")),
            Some(&reuse_key),
        )?;
        if reused {
            return Ok(json!({"job_id": job_id, "reused": true}));
        }
        let context = Arc::clone(self);
        let worker_id = job_id.clone();
        if thread::Builder::new()
            .name(format!("runtime-{}", &job_id[..8]))
            .spawn(move || {
                let result = native.change_runtime(&instance_id, &spec, |stage, percent| {
                    context.update_job(&worker_id, |job| {
                        job.status = JobState::Running;
                        job.stage = stage.to_owned();
                        job.progress_percent = percent;
                    });
                });
                context.finish_job(
                    &worker_id,
                    result,
                    "Runtime saved; safety backup available in Backups",
                );
            })
            .is_err()
        {
            self.finish_job(&job_id, Err("Could not start runtime job".to_owned()), "");
            return Err("Could not start runtime job".to_owned());
        }
        Ok(json!({"job_id": job_id, "reused": false}))
    }

    fn start_server_trial(
        self: &Arc<Self>,
        instance_id: String,
        trial: ServerTrial,
    ) -> Result<Value, String> {
        self.native_manager(&instance_id)?;
        if instance_id.len() > 128 {
            return Err("Invalid server ID.".into());
        }
        let (kind, completion) = match &trial {
            ServerTrial::Modpack {
                installed_version_id,
                version_id,
            } => {
                if [installed_version_id, version_id].iter().any(|id| {
                    id.is_empty()
                        || id.len() > 64
                        || !id.bytes().all(|byte| byte.is_ascii_alphanumeric())
                }) || installed_version_id == version_id
                {
                    return Err("Choose a different, valid catalog release to test.".into());
                }
                (
                    "server_modpack_preview",
                    "Fresh-world trial passed. Update not installed.",
                )
            }
            ServerTrial::Clone { .. } => (
                "server_clone_trial",
                "Startup checks passed. Temporary clone removed.",
            ),
        };
        let (job_id, _) = self.queue_job(kind, Some(&format!("server:{instance_id}")), None)?;
        let context = Arc::clone(self);
        let worker = job_id.clone();
        if thread::Builder::new()
            .name(format!("server-trial-{}", &job_id[..8]))
            .spawn(move || {
                context.update_job(&worker, |job| {
                    job.status = JobState::Running;
                    job.stage = "Checking the stopped server".to_owned();
                    job.progress_percent = 1;
                });
                let result = context.native_manager(&instance_id).and_then(|native| {
                    let progress =
                        |stage: &str, percent| context.report_job_progress(&worker, stage, percent);
                    match trial {
                        ServerTrial::Modpack {
                            installed_version_id,
                            version_id,
                        } => native.preview_modpack_update(
                            &instance_id,
                            &installed_version_id,
                            &version_id,
                            &progress,
                        ),
                        ServerTrial::Clone { include_world } => {
                            native.clone_server_trial(&instance_id, include_world, &progress)
                        }
                    }
                });
                context.finish_job(&worker, result, completion)
            })
            .is_err()
        {
            self.finish_job(&job_id, Err("Could not start the server trial.".into()), "");
            return Err("Could not start the server trial.".into());
        }
        Ok(json!({"job_id":job_id}))
    }

    fn start_transfer_job(
        self: &Arc<Self>,
        instance_id: String,
        spec: helix_privd::ServerTransferSpec,
    ) -> Result<Value, String> {
        spec.validate()?;
        self.native_manager(&instance_id)?;
        self.native_manager(&spec.target_id)
            .map_err(|_| "the target must be a Helix-managed server".to_owned())?;
        let native = Arc::clone(
            self.native
                .as_ref()
                .ok_or("Server manager is unavailable")?,
        );
        let reuse_key = serde_json::to_string(&(&instance_id, &spec)).map_err(|e| e.to_string())?;
        let (job_id, reused) = self.queue_job(
            "server_transfer",
            Some(&format!("server:{}", spec.target_id)),
            Some(&reuse_key),
        )?;
        if reused {
            return Ok(json!({"job_id": job_id, "reused": true}));
        }
        let context = Arc::clone(self);
        let worker_id = job_id.clone();
        if thread::Builder::new()
            .name(format!("transfer-{}", &job_id[..8]))
            .spawn(move || {
                let result = native.transfer_content(&instance_id, &spec, |stage, percent| {
                    context.update_job(&worker_id, |job| {
                        job.status = JobState::Running;
                        job.stage = stage.to_owned();
                        job.progress_percent = percent;
                    });
                });
                context.finish_job(
                    &worker_id,
                    result,
                    "Copied; the target's safety backup is in its Backups",
                );
            })
            .is_err()
        {
            self.finish_job(&job_id, Err("Could not start the transfer".to_owned()), "");
            return Err("Could not start the transfer".to_owned());
        }
        Ok(json!({"job_id": job_id, "reused": false}))
    }

    fn start_player_load(
        self: &Arc<Self>,
        instance_id: String,
        players: u8,
        duration_seconds: u16,
    ) -> Result<Value, String> {
        self.native_manager(&instance_id)?.check_player_load(
            &instance_id,
            players,
            duration_seconds,
        )?;
        let (job_id, _) = self.queue_job(
            "server_player_load",
            Some(&format!("server:{instance_id}")),
            None,
        )?;
        let context = Arc::clone(self);
        let worker = job_id.clone();
        if thread::Builder::new()
            .name(format!("player-load-{}", &job_id[..8]))
            .spawn(move || {
                context.update_job(&worker, |job| {
                    job.status = JobState::Running;
                    job.stage = "Checking temporary benchmark server".to_owned();
                    job.progress_percent = 1;
                });
                let result = context.native_manager(&instance_id).and_then(|native| {
                    native.run_player_load(
                        &instance_id,
                        players,
                        duration_seconds,
                        &|stage, percent| context.report_job_progress(&worker, stage, percent),
                    )
                });
                context.finish_job(&worker, result, "Player load test finished");
            })
            .is_err()
        {
            self.finish_job(
                &job_id,
                Err("could not start the player load test".to_owned()),
                "",
            );
            return Err("could not start the player load test".to_owned());
        }
        Ok(json!({"job_id":job_id}))
    }

    fn start_server_action_job(
        self: &Arc<Self>,
        instance_id: String,
        action: helix_privd::ServerAction,
    ) -> Result<Value, String> {
        let native = Arc::clone(
            self.native
                .as_ref()
                .ok_or_else(|| "the Helix server manager is not configured".to_owned())?,
        );
        let action_name = match action {
            helix_privd::ServerAction::Start => "start",
            helix_privd::ServerAction::Stop => "stop",
            helix_privd::ServerAction::Restart => "restart",
            helix_privd::ServerAction::Kill => "kill",
            helix_privd::ServerAction::Update => "update",
            helix_privd::ServerAction::Backup => "backup",
        };
        let resource_key = if action == helix_privd::ServerAction::Kill {
            format!("server:{instance_id}:kill")
        } else {
            format!("server:{instance_id}")
        };
        if action == helix_privd::ServerAction::Kill {
            self.reject_kill_during_mutating_job(&instance_id)?;
        }
        let reuse_key = format!("action:{action_name}");
        let (job_id, reused) = self.queue_job(
            &format!("server_{action_name}"),
            Some(&resource_key),
            Some(&reuse_key),
        )?;
        if reused {
            return Ok(json!({"job_id": job_id, "reused": true}));
        }
        let context = Arc::clone(self);
        let worker_job_id = job_id.clone();
        if thread::Builder::new()
            .name(format!("server-job-{}", &job_id[..8]))
            .spawn(move || {
                let stage = match action {
                    helix_privd::ServerAction::Start => "Starting Minecraft",
                    helix_privd::ServerAction::Stop => "Stopping Minecraft cleanly",
                    helix_privd::ServerAction::Restart => "Restarting and checking Minecraft",
                    helix_privd::ServerAction::Kill => "Killing the container now",
                    helix_privd::ServerAction::Update => "Backing up and checking for an update",
                    helix_privd::ServerAction::Backup => "Creating a consistent backup",
                };
                context.update_job(&worker_job_id, |job| {
                    job.status = JobState::Running;
                    job.stage = stage.to_owned();
                    job.progress_percent = 10;
                });
                let result = native.server_action_reporting(
                    &instance_id,
                    action,
                    |blocker| {
                        context.update_job(&worker_job_id, |job| {
                            job.stage = blocker.map_or_else(
                                || stage.to_owned(),
                                |blocker| format!("Waiting for {blocker}"),
                            );
                        });
                    },
                    &|label, percent| context.report_job_progress(&worker_job_id, label, percent),
                );
                let completion_stage = server_action_completion_stage(action, &result);
                context.finish_job(&worker_job_id, result, completion_stage);
            })
            .is_err()
        {
            self.finish_job(
                &job_id,
                Err("could not start the server action job".to_owned()),
                "",
            );
            return Err("could not start the server action job".to_owned());
        }
        Ok(json!({"job_id": job_id, "reused": false}))
    }

    fn reject_kill_during_mutating_job(&self, instance_id: &str) -> Result<(), String> {
        let resource_key = format!("server:{instance_id}");
        let jobs = self
            .jobs
            .lock()
            .map_err(|_| "job registry failed".to_owned())?;
        let blocked = jobs.values().any(|job| {
            job.resource_key.as_deref() == Some(resource_key.as_str())
                && matches!(job.status, JobState::Queued | JobState::Running)
                && !matches!(
                    job.kind.as_str(),
                    "server_start" | "server_stop" | "server_restart"
                )
        });
        if blocked {
            Err(
                "cannot kill this server while a backup, update, restore, or install is in progress"
                    .to_owned(),
            )
        } else {
            Ok(())
        }
    }

    fn start_restore_job(
        self: &Arc<Self>,
        instance_id: String,
        backup_id: String,
        task: BackupTask,
    ) -> Result<Value, String> {
        let native = Arc::clone(
            self.native
                .as_ref()
                .ok_or_else(|| "the Helix server manager is not configured".to_owned())?,
        );
        if !instance_id.starts_with("helix:") {
            return Err("backups can be restored only to Helix-owned servers".to_owned());
        }
        let resource_key = format!("server:{instance_id}");
        let (kind, reuse_key, stage, done) = match task {
            BackupTask::Restore => (
                "server_restore",
                format!("restore:{backup_id}"),
                "Creating a safety backup and restoring files",
                "Restore complete",
            ),
            BackupTask::Verify => (
                "backup_verify",
                format!("verify:{backup_id}"),
                "Checking backup identity and definition",
                "Archive and definition checked",
            ),
        };
        let (job_id, reused) = self.queue_job(kind, Some(&resource_key), Some(&reuse_key))?;
        if reused {
            return Ok(json!({"job_id": job_id, "reused": true}));
        }
        let context = Arc::clone(self);
        let worker_job_id = job_id.clone();
        if thread::Builder::new()
            .name(format!("restore-job-{}", &job_id[..8]))
            .spawn(move || {
                context.update_job(&worker_job_id, |job| {
                    job.status = JobState::Running;
                    job.stage = stage.to_owned();
                    job.progress_percent = 10;
                });
                let result = match task {
                    BackupTask::Restore => native.restore_backup(&instance_id, &backup_id),
                    BackupTask::Verify => {
                        native.verify_backup(&instance_id, &backup_id, |message| {
                            context.report_job_progress(&worker_job_id, message, 40);
                        })
                    }
                };
                context.finish_job(&worker_job_id, result, done);
            })
            .is_err()
        {
            self.finish_job(
                &job_id,
                Err("could not start the restore job".to_owned()),
                "",
            );
            return Err("could not start the restore job".to_owned());
        }
        Ok(json!({"job_id": job_id, "reused": false}))
    }

    fn migrate_preflight(&self, source: ServerMigrateSource) -> Result<Value, String> {
        let resolved = self.resolve_migrate_source(&source)?;
        let mapped = if resolved.game == GameKind::Minecraft {
            Some(if resolved.source_kind == "amp" {
                migrate_plan::resolve_minecraft_software(
                    &resolved.software_raw,
                    &resolved.game_root,
                )?
            } else {
                migrate_plan::detect_minecraft_software_from_root(&resolved.game_root)?
            })
        } else {
            None
        };
        let copy_server_jar = mapped.as_ref().is_some_and(|mapped| mapped.copy_server_jar);
        let report =
            migrate_plan::scan_overlay(resolved.game, &resolved.game_root, copy_server_jar)?;
        let configured = migrate_plan::minecraft_version_for_create(&resolved.version_raw);
        let detected_version = if resolved.game == GameKind::Minecraft {
            migrate_plan::detect_minecraft_version(&resolved.game_root)
        } else {
            None
        };
        let version = match &detected_version {
            Some(detected) => migrate_plan::MinecraftVersionChoice {
                version: detected.clone(),
                used_latest: false,
            },
            None => configured.clone(),
        };
        let terraria_software = if resolved.game == GameKind::Terraria {
            Some(migrate_plan::detect_terraria_software(&resolved.game_root)?)
        } else {
            None
        };
        let mut blockers = Vec::new();
        if resolved.running {
            blockers.push(
                "Stop the source server first. A live world copy can miss chunks or lock files."
                    .to_owned(),
            );
        }
        let mut notes = vec![
            "Helix copies into a new native server. AMP and Pterodactyl files are not edited or deleted.".to_owned(),
        ];
        if resolved.game == GameKind::Minecraft {
            match &detected_version {
                Some(detected) if !configured.used_latest && configured.version != *detected => {
                    notes.push(format!(
                        "The panel lists {}, but the server last ran Minecraft {detected}. Helix uses {detected} so the world is not upgraded or downgraded.",
                        configured.version
                    ));
                }
                Some(_) => {}
                None if version.used_latest => notes.push(
                    "Helix could not tell which Minecraft version this world last ran. Enter it below (the server log's first lines show it). Installing a newer version upgrades the world permanently."
                        .to_owned(),
                ),
                None => notes.push(format!(
                    "Helix could not confirm the version from the server's own files, so it uses the panel's {}. Check it matches before copying.",
                    version.version
                )),
            }
        }
        let owner = resolved.amp_instance_name.as_deref();
        let native = self.native.as_deref();
        let port_problem = |port: u16, udp: bool| -> Option<String> {
            if resolved.running {
                None
            } else {
                native.and_then(|native| native.import_port_problem(port, owner, udp))
            }
        };
        let source_port_problem = resolved
            .source_game_port
            .and_then(|port| port_problem(port, true));
        let plugin_ports = if resolved.game == GameKind::Minecraft {
            migrate_plan::detect_plugin_ports(&resolved.game_root, resolved.source_game_port)
        } else {
            Vec::new()
        };
        let plugin_ports_json = plugin_ports
            .iter()
            .map(|entry| {
                let problem = port_problem(entry.port, entry.protocol.udp());
                json!({
                    "port": entry.port,
                    "protocol": entry.protocol,
                    "label": entry.label,
                    "available": problem.is_none(),
                    "reason": problem
                })
            })
            .collect::<Vec<_>>();
        if resolved.source_start_on_boot {
            notes.push(
                "AMP still starts this instance with the host. Turn off its autostart in AMP after the copy, or both servers will try to use the same ports after a reboot."
                    .to_owned(),
            );
        }
        if resolved.running {
            notes.push("Port checks run again once the source is stopped.".to_owned());
        }
        if resolved.source_kind == "folder" {
            notes.push(
                "Stop the Pterodactyl or AMP server yourself. Helix cannot see Wings power state from a folder path.".to_owned(),
            );
        }
        match resolved.game {
            GameKind::Minecraft => notes.push(
                "Helix installs a fresh Java loader, then copies worlds, plugins, mods, and configs. AMP Java, logs, backups, and kvp stay behind.".to_owned(),
            ),
            GameKind::VRising => notes.push(
                "Helix installs V Rising in its isolated runtime, then copies saves. Wine/SteamCMD folders from AMP are skipped.".to_owned(),
            ),
            GameKind::Valheim => notes.push(
                "Helix installs the Linux dedicated server, then copies worlds and BepInEx plugins. If the world is not named Dedicated, Helix also keeps a copy as Dedicated so the server loads it.".to_owned(),
            ),
            GameKind::Terraria => notes.push(
                "Helix installs Terraria or tModLoader, then copies worlds and .tmod files. If the world is not named world.wld, Helix also keeps a copy as world.wld so the dedicated server loads it.".to_owned(),
            ),
            GameKind::Palworld => notes.push(
                "Helix installs the Palworld dedicated server in its isolated runtime, then copies Pal/Saved worlds and settings. SteamCMD folders and server binaries from the source are skipped.".to_owned(),
            ),
            _ => {
                let display = native::game_def::game_def(resolved.game)
                    .map(|def| def.display)
                    .unwrap_or("the game");
                notes.push(format!(
                    "Helix installs {display} in its isolated runtime, then copies saves and settings. SteamCMD folders and server binaries from the source are skipped."
                ));
            }
        }
        if let Some(mapped) = mapped.as_ref()
            && let Some(warning) = mapped.warning
        {
            notes.push(warning.to_owned());
        }
        Ok(json!({
            "schema_version": 1,
            "game": resolved.game,
            "source_kind": resolved.source_kind,
            "source_id": resolved.source_id,
            "source_name": resolved.source_name,
            "source_path": resolved.source_path,
            "game_root": resolved.game_root,
            "software": mapped.as_ref().map(|mapped| mapped.software),
            "terraria_software": terraria_software,
            "copy_server_jar": copy_server_jar,
            "version": version.version,
            "version_used_latest": version.used_latest,
            "memory_mb": resolved.memory_mb,
            "max_players": resolved.max_players,
            "detected_version": detected_version,
            "source_game_port": resolved.source_game_port,
            "source_port_available": resolved.source_game_port.is_some() && source_port_problem.is_none(),
            "source_port_problem": source_port_problem,
            "source_start_on_boot": resolved.source_start_on_boot,
            "plugin_ports": plugin_ports_json,
            "running": resolved.running,
            "status": resolved.status,
            "files": report.files,
            "bytes": report.bytes,
            "skipped": report.skipped,
            "copies": report.copies,
            "skips": report.skips,
            "warning": mapped.as_ref().and_then(|mapped| mapped.warning),
            "blockers": blockers,
            "notes": notes
        }))
    }

    fn resolve_migrate_source(
        &self,
        source: &ServerMigrateSource,
    ) -> Result<ResolvedMigrate, String> {
        match source {
            ServerMigrateSource::Amp { instance_id } => {
                let amp = self
                    .amp
                    .as_deref()
                    .ok_or_else(|| "AMP is not configured on this host".to_owned())?;
                let handle = amp.migrate_handle(instance_id)?;
                let (game, game_root) = migrate_plan::find_game_root(&handle.path)?;
                let source_game_port = if game == GameKind::Minecraft {
                    handle.game_port.or_else(|| {
                        migrate_plan::read_source_properties(&game_root)
                            .and_then(|text| properties_port(&text))
                    })
                } else {
                    None
                };
                Ok(ResolvedMigrate {
                    source_kind: "amp",
                    source_id: handle.id,
                    source_name: handle.name,
                    source_path: handle.path,
                    game_root,
                    game,
                    running: handle.running,
                    status: handle.status,
                    software_raw: handle.software,
                    version_raw: handle.version,
                    memory_mb: handle.memory_mb,
                    max_players: handle.max_players,
                    amp_instance_name: handle.instance_name,
                    source_game_port,
                    source_start_on_boot: handle.start_on_boot,
                })
            }
            ServerMigrateSource::Folder { path } => {
                if path.len() > migrate_plan::MAX_MIGRATE_PATH_BYTES {
                    return Err("that folder path is too long".to_owned());
                }
                let canonical = self.files.existing_managed_directory(path)?;
                let (game, game_root) = migrate_plan::find_game_root(&canonical)?;
                let memory_mb = match game {
                    GameKind::Minecraft => 4_096,
                    GameKind::VRising => 4_096,
                    GameKind::Valheim => 2_048,
                    GameKind::Terraria => 1_024,
                    GameKind::Palworld => 8_192,
                    _ => native::game_def::game_def(game)
                        .map(|def| def.defaults.0)
                        .unwrap_or(4_096),
                };
                let max_players = match game {
                    GameKind::Minecraft => 20,
                    GameKind::VRising => 40,
                    GameKind::Valheim => 10,
                    GameKind::Terraria => 8,
                    GameKind::Palworld => 32,
                    _ => native::game_def::game_def(game)
                        .map(|def| def.defaults.1)
                        .unwrap_or(16),
                };
                let software_raw = match game {
                    GameKind::Minecraft => migrate_plan::minecraft_software_label(
                        migrate_plan::detect_minecraft_software_from_root(&game_root)?.software,
                    )
                    .to_owned(),
                    GameKind::VRising => "V Rising".to_owned(),
                    GameKind::Valheim => "Valheim".to_owned(),
                    GameKind::Terraria => match migrate_plan::detect_terraria_software(&game_root)?
                    {
                        TerrariaSoftware::Tmodloader => "tModLoader".to_owned(),
                        TerrariaSoftware::Vanilla => "Terraria".to_owned(),
                    },
                    GameKind::Palworld => "Palworld".to_owned(),
                    _ => native::game_def::game_def(game)
                        .map(|def| def.display)
                        .unwrap_or("Dedicated")
                        .to_owned(),
                };
                let source_game_port = if game == GameKind::Minecraft {
                    migrate_plan::read_source_properties(&game_root)
                        .and_then(|text| properties_port(&text))
                } else {
                    None
                };
                Ok(ResolvedMigrate {
                    source_kind: "folder",
                    source_id: canonical.to_string_lossy().into_owned(),
                    source_name: game_root
                        .file_name()
                        .and_then(|value| value.to_str())
                        .unwrap_or("Copied server")
                        .to_owned(),
                    source_path: canonical,
                    game_root,
                    game,
                    running: false,
                    status: "folder".to_owned(),
                    software_raw,
                    version_raw: "latest".to_owned(),
                    memory_mb,
                    max_players,
                    amp_instance_name: None,
                    source_game_port,
                    source_start_on_boot: false,
                })
            }
        }
    }

    fn start_migrate_job(self: &Arc<Self>, spec: ServerMigrateSpec) -> Result<Value, String> {
        if spec.software == Some(MinecraftSoftware::Calcite) {
            return Err("Calcite nightly is available only for a new Minecraft server.".to_owned());
        }
        if !spec.copy_acknowledged {
            return Err(
                "confirm that Helix will copy into a new native server and leave the source manager alone"
                    .to_owned(),
            );
        }
        if !spec.source_stopped {
            return Err("confirm the source server is stopped before copying".to_owned());
        }
        let resolved = self.resolve_migrate_source(&spec.source)?;
        if resolved.running {
            return Err(
                "stop the source server first. Helix will not copy a live world.".to_owned(),
            );
        }
        let game = spec.game.unwrap_or(resolved.game);
        if game != resolved.game {
            return Err("that folder is a different game than the one you selected".to_owned());
        }
        spec.validate_for_game(game)?;
        if game == GameKind::Minecraft {
            let requested = spec.version.as_deref().unwrap_or(&resolved.version_raw);
            let detected = migrate_plan::detect_minecraft_version(&resolved.game_root);
            if migrate_plan::minecraft_version_for_create(requested).used_latest {
                return Err(match detected {
                    Some(detected) => format!(
                        "choose the exact Minecraft version for this copy; the server last ran {detected}"
                    ),
                    None => "choose the exact Minecraft version this world last ran; Helix will not install the newest version over an existing world".to_owned(),
                });
            }
            if let Some(detected) = detected
                && migrate_plan::minecraft_version_is_older(requested, &detected)
            {
                return Err(format!(
                    "this world last ran Minecraft {detected}; copying it onto {} would downgrade it and can corrupt chunks",
                    requested.trim()
                ));
            }
        }
        let resource = match game {
            GameKind::Minecraft => "minecraft:create".to_owned(),
            GameKind::VRising => "vrising:create".to_owned(),
            GameKind::Valheim => "valheim:create".to_owned(),
            GameKind::Terraria => "terraria:create".to_owned(),
            GameKind::Palworld => "palworld:create".to_owned(),
            _ if game.uses_shared_spec() => format!("{}:create", game.slug()),
            _ => return Err("that game is not natively supported".to_owned()),
        };
        let reuse = format!("migrate:{}", resolved.source_id);
        let native = Arc::clone(
            self.native
                .as_ref()
                .ok_or_else(|| "the Helix server manager is not configured".to_owned())?,
        );
        let (job_id, reused) =
            self.queue_job("server_migrate", Some(resource.as_str()), Some(&reuse))?;
        if reused {
            return Ok(json!({"job_id": job_id, "reused": true}));
        }
        let context = Arc::clone(self);
        let worker_job_id = job_id.clone();
        let overlay = resolved.game_root.clone();
        let plugin_ports = if game == GameKind::Minecraft {
            migrate_plan::detect_plugin_ports(&overlay, None)
        } else {
            Vec::new()
        };
        if thread::Builder::new()
            .name(format!("migrate-job-{}", &job_id[..8]))
            .spawn(move || {
                context.update_job(&worker_job_id, |job| {
                    job.status = JobState::Running;
                    job.stage = "Copying into a new Helix server".to_owned();
                    job.progress_percent = 4;
                });
                // The stopped source's own ports move with it; nothing else in AMP may list them.
                let mut released = Vec::new();
                if let (Some(amp), Some(owner)) = (
                    context.amp.as_deref(),
                    resolved.amp_instance_name.as_deref(),
                ) {
                    let wanted = spec
                        .game_port
                        .into_iter()
                        .chain(plugin_ports.iter().map(|entry| entry.port));
                    for port in wanted {
                        if !amp.port_claimed_outside(port, owner) {
                            released.push(amp.release_port_for_migration(port));
                        }
                    }
                }
                let result = match game {
                    GameKind::Minecraft => context.migrate_minecraft(
                        &native,
                        &spec,
                        &resolved,
                        &overlay,
                        &plugin_ports,
                        |stage, progress| {
                            context.update_job(&worker_job_id, |job| {
                                job.stage = stage.to_owned();
                                job.progress_percent = progress;
                            });
                        },
                    ),
                    GameKind::VRising => {
                        context.migrate_vrising(&native, &spec, &overlay, |stage, progress| {
                            context.update_job(&worker_job_id, |job| {
                                job.stage = stage.to_owned();
                                job.progress_percent = progress;
                            });
                        })
                    }
                    GameKind::Valheim => {
                        context.migrate_valheim(&native, &spec, &overlay, |stage, progress| {
                            context.update_job(&worker_job_id, |job| {
                                job.stage = stage.to_owned();
                                job.progress_percent = progress;
                            });
                        })
                    }
                    GameKind::Terraria => {
                        context.migrate_terraria(&native, &spec, &overlay, |stage, progress| {
                            context.update_job(&worker_job_id, |job| {
                                job.stage = stage.to_owned();
                                job.progress_percent = progress;
                            });
                        })
                    }
                    GameKind::Palworld => {
                        context.migrate_palworld(&native, &spec, &overlay, |stage, progress| {
                            context.update_job(&worker_job_id, |job| {
                                job.stage = stage.to_owned();
                                job.progress_percent = progress;
                            });
                        })
                    }
                    _ => context.migrate_managed_game(
                        &native,
                        game,
                        &spec,
                        &overlay,
                        |stage, progress| {
                            context.update_job(&worker_job_id, |job| {
                                job.stage = stage.to_owned();
                                job.progress_percent = progress;
                            });
                        },
                    ),
                };
                drop(released);
                context.update_job(&worker_job_id, |job| match result {
                    Ok(value) => {
                        job.status = JobState::Complete;
                        job.stage = "Copied".to_owned();
                        job.progress_percent = 100;
                        job.result = Some(value);
                    }
                    Err(message) => {
                        job.status = JobState::Failed;
                        job.stage = "Failed".to_owned();
                        job.error = Some(message);
                    }
                });
            })
            .is_err()
        {
            self.finish_job(&job_id, Err("could not start the copy job".to_owned()), "");
            return Err("could not start the copy job".to_owned());
        }
        Ok(json!({"job_id": job_id, "reused": false}))
    }

    fn migrate_minecraft<F>(
        &self,
        native: &NativeManager,
        spec: &ServerMigrateSpec,
        resolved: &ResolvedMigrate,
        overlay: &Path,
        plugin_ports: &[migrate_plan::DetectedPluginPort],
        progress: F,
    ) -> Result<Value, String>
    where
        F: FnMut(&str, u8),
    {
        let mapped = if let Some(software) = spec.software {
            migrate_plan::MappedMinecraftSoftware {
                software,
                copy_server_jar: matches!(software, MinecraftSoftware::Custom),
                warning: None,
            }
        } else {
            migrate_plan::resolve_minecraft_software(&resolved.software_raw, overlay)?
        };
        let version = spec
            .version
            .as_deref()
            .map(migrate_plan::minecraft_version_for_create)
            .unwrap_or_else(|| migrate_plan::minecraft_version_for_create(&resolved.version_raw));
        let mut create = MinecraftCreateSpec {
            level_seed: None,
            benchmark_minutes: None,
            online_mode: true,
            pumpkin_bedrock_port: None,
            name: spec.name.clone(),
            software: mapped.software,
            version: version.version,
            memory_mb: spec.memory_mb,
            cpu_millis: spec.cpu_millis,
            max_players: spec.max_players,
            game_port: spec.game_port,
            network_exposure: spec.network_exposure,
            start_on_boot: spec.start_on_boot,
            eula_accepted: spec.eula_accepted,
            custom_jar: None,
        };
        if mapped.copy_server_jar {
            let jar = migrate_plan::find_minecraft_server_jar(overlay)?;
            let mut staged = native.stage_migrate_jar(&jar)?;
            staged.java_version = migrate_plan::java_for_minecraft_version(&create.version);
            create.software = MinecraftSoftware::Custom;
            create.custom_jar = Some(staged);
            if create.version.eq_ignore_ascii_case("latest") {
                return Err(
                    "custom JAR copies need the exact Minecraft version (for example 1.21.8)"
                        .to_owned(),
                );
            }
        }
        let extra_ports = plugin_ports
            .iter()
            .map(migrate_plan::DetectedPluginPort::to_spec)
            .collect::<Vec<_>>();
        native
            .create_minecraft_with_ports(&create, Some(overlay), &extra_ports, progress)
            .map(|value| self.apply_creation_exposure(value, &spec.name, spec.network_exposure))
    }

    fn migrate_vrising<F>(
        &self,
        native: &NativeManager,
        spec: &ServerMigrateSpec,
        overlay: &Path,
        progress: F,
    ) -> Result<Value, String>
    where
        F: FnMut(&str, u8),
    {
        let create = VRisingCreateSpec {
            name: spec.name.clone(),
            memory_mb: spec.memory_mb,
            cpu_millis: spec.cpu_millis,
            max_players: spec.max_players,
            game_port: spec.game_port,
            query_port: spec.query_port,
            network_exposure: spec.network_exposure,
            list_on_browser: spec.list_on_browser,
            start_on_boot: spec.start_on_boot,
            wine_runtime_acknowledged: spec.wine_runtime_acknowledged,
        };
        native
            .create_vrising(&create, Some(overlay), progress)
            .map(|value| self.apply_creation_exposure(value, &spec.name, spec.network_exposure))
    }

    fn migrate_valheim<F>(
        &self,
        native: &NativeManager,
        spec: &ServerMigrateSpec,
        overlay: &Path,
        progress: F,
    ) -> Result<Value, String>
    where
        F: FnMut(&str, u8),
    {
        let create = ValheimCreateSpec {
            settings: Default::default(),
            name: spec.name.clone(),
            memory_mb: spec.memory_mb,
            cpu_millis: spec.cpu_millis,
            max_players: spec.max_players,
            game_port: spec.game_port,
            network_exposure: spec.network_exposure,
            start_on_boot: spec.start_on_boot,
        };
        native
            .create_valheim(&create, Some(overlay), progress)
            .map(|value| self.apply_creation_exposure(value, &spec.name, spec.network_exposure))
    }

    fn migrate_terraria<F>(
        &self,
        native: &NativeManager,
        spec: &ServerMigrateSpec,
        overlay: &Path,
        progress: F,
    ) -> Result<Value, String>
    where
        F: FnMut(&str, u8),
    {
        let create = TerrariaCreateSpec {
            name: spec.name.clone(),
            software: migrate_plan::detect_terraria_software(overlay)?,
            memory_mb: spec.memory_mb,
            cpu_millis: spec.cpu_millis,
            max_players: spec.max_players,
            game_port: spec.game_port,
            network_exposure: spec.network_exposure,
            start_on_boot: spec.start_on_boot,
        };
        native
            .create_terraria(&create, Some(overlay), progress)
            .map(|value| self.apply_creation_exposure(value, &spec.name, spec.network_exposure))
    }

    fn migrate_palworld<F>(
        &self,
        native: &NativeManager,
        spec: &ServerMigrateSpec,
        overlay: &Path,
        progress: F,
    ) -> Result<Value, String>
    where
        F: FnMut(&str, u8),
    {
        let create = PalworldCreateSpec {
            name: spec.name.clone(),
            memory_mb: spec.memory_mb,
            cpu_millis: spec.cpu_millis,
            max_players: spec.max_players,
            game_port: spec.game_port,
            query_port: spec.query_port,
            network_exposure: spec.network_exposure,
            list_on_browser: spec.list_on_browser,
            start_on_boot: spec.start_on_boot,
            server_password: None,
        };
        native
            .create_palworld(&create, Some(overlay), progress)
            .map(|value| self.apply_creation_exposure(value, &spec.name, spec.network_exposure))
    }

    fn migrate_managed_game<F>(
        &self,
        native: &NativeManager,
        game: GameKind,
        spec: &ServerMigrateSpec,
        overlay: &Path,
        progress: F,
    ) -> Result<Value, String>
    where
        F: FnMut(&str, u8),
    {
        let caves =
            game == GameKind::DontStarveTogether && migrate_plan::dst_overlay_has_caves(overlay);
        let create = GameCreateSpec {
            name: spec.name.clone(),
            memory_mb: spec.memory_mb,
            cpu_millis: spec.cpu_millis,
            max_players: spec.max_players,
            game_port: spec.game_port,
            query_port: spec.query_port,
            network_exposure: spec.network_exposure,
            list_on_browser: spec.list_on_browser,
            start_on_boot: spec.start_on_boot,
            server_password: None,
            admin_password: None,
            cluster_token: None,
            caves,
            world_seed: None,
            world_size: None,
            world_name: None,
            wine_runtime_acknowledged: spec.wine_runtime_acknowledged,
        };
        native
            .create_managed_game(game, &create, Some(overlay), progress)
            .map(|value| self.apply_creation_exposure(value, &spec.name, spec.network_exposure))
    }

    fn start_creation(
        self: &Arc<Self>,
        create: BrokerRequest,
        pending: Option<&[String]>,
    ) -> Result<Value, String> {
        match create {
            BrokerRequest::CreateMinecraft { spec } => self.start_minecraft_job(spec, pending),
            BrokerRequest::CreateMinecraftModpack { spec } => {
                self.start_minecraft_modpack_job(spec, pending)
            }
            BrokerRequest::CreateVRising { spec } => self.start_vrising_job(spec, pending),
            BrokerRequest::CreateValheim { spec } => self.start_valheim_job(spec, pending),
            BrokerRequest::CreateTerraria { spec } => self.start_terraria_job(spec, pending),
            BrokerRequest::CreatePalworld { spec } => self.start_palworld_job(spec, pending),
            BrokerRequest::CreateGame { game, spec } => {
                self.start_managed_game_job(game, spec, pending)
            }
            _ => Err("expected a server creation request".to_owned()),
        }
    }

    fn start_managed_game_job(
        self: &Arc<Self>,
        game: GameKind,
        spec: GameCreateSpec,
        pending: Option<&[String]>,
    ) -> Result<Value, String> {
        if !game.uses_shared_spec() {
            return Err("that game is not natively supported".to_owned());
        }
        spec.validate_for(game)?;
        let slug = game.slug();
        let native = Arc::clone(
            self.native
                .as_ref()
                .ok_or_else(|| "the Helix server manager is not configured".to_owned())?,
        );
        let (job_id, _) = self.queue_creation(
            &format!("{slug}_create"),
            &format!("{slug}:create"),
            pending,
        )?;

        let context = Arc::clone(self);
        let worker_job_id = job_id.clone();
        let name = spec.name.clone();
        if thread::Builder::new()
            .name(format!("{slug}-job-{}", &job_id[..8]))
            .spawn(move || {
                context.update_job(&worker_job_id, |job| {
                    job.status = JobState::Running;
                    job.stage = "Preparing".to_owned();
                    job.progress_percent = 2;
                });
                let result = native
                    .create_managed_game(game, &spec, None, |stage, progress| {
                        context.update_job(&worker_job_id, |job| {
                            job.stage = stage.to_owned();
                            job.progress_percent = progress;
                        });
                    })
                    .map(|value| {
                        context.apply_creation_exposure(value, &name, spec.network_exposure)
                    });
                context.update_job(&worker_job_id, |job| match result {
                    Ok(value) => {
                        job.status = JobState::Complete;
                        job.stage = "Online".to_owned();
                        job.progress_percent = 100;
                        job.result = Some(value);
                    }
                    Err(message) => {
                        job.status = JobState::Failed;
                        job.stage = "Failed".to_owned();
                        job.error = Some(message);
                    }
                });
            })
            .is_err()
        {
            self.finish_job(
                &job_id,
                Err("could not start the installation job".to_owned()),
                "",
            );
            return Err("could not start the installation job".to_owned());
        }

        Ok(json!({"job_id": job_id, "reused": false}))
    }

    fn start_minecraft_job(
        self: &Arc<Self>,
        spec: MinecraftCreateSpec,
        pending: Option<&[String]>,
    ) -> Result<Value, String> {
        let native = Arc::clone(
            self.native
                .as_ref()
                .ok_or_else(|| "the Helix server manager is not configured".to_owned())?,
        );
        let (job_id, _) = self.queue_creation("minecraft_create", "minecraft:create", pending)?;

        let context = Arc::clone(self);
        let worker_job_id = job_id.clone();
        if thread::Builder::new()
            .name(format!("minecraft-job-{}", &job_id[..8]))
            .spawn(move || {
                context.update_job(&worker_job_id, |job| {
                    job.status = JobState::Running;
                    job.stage = "Preparing".to_owned();
                    job.progress_percent = 2;
                });
                let result = native
                    .create_minecraft(&spec, None, |stage, progress| {
                        context.update_job(&worker_job_id, |job| {
                            job.stage = stage.to_owned();
                            job.progress_percent = progress;
                        });
                    })
                    .map(|value| {
                        context.apply_creation_exposure(value, &spec.name, spec.network_exposure)
                    });
                context.update_job(&worker_job_id, |job| match result {
                    Ok(value) => {
                        job.status = JobState::Complete;
                        job.stage = "Online".to_owned();
                        job.progress_percent = 100;
                        job.result = Some(value);
                    }
                    Err(message) => {
                        job.status = JobState::Failed;
                        job.stage = "Failed".to_owned();
                        job.error = Some(message);
                    }
                });
            })
            .is_err()
        {
            self.finish_job(
                &job_id,
                Err("could not start the Minecraft installation job".to_owned()),
                "",
            );
            return Err("could not start the Minecraft installation job".to_owned());
        }

        Ok(json!({"job_id": job_id, "reused": false}))
    }

    fn start_vrising_job(
        self: &Arc<Self>,
        spec: VRisingCreateSpec,
        pending: Option<&[String]>,
    ) -> Result<Value, String> {
        let native = Arc::clone(
            self.native
                .as_ref()
                .ok_or_else(|| "the Helix server manager is not configured".to_owned())?,
        );
        let (job_id, _) = self.queue_creation("vrising_create", "vrising:create", pending)?;

        let context = Arc::clone(self);
        let worker_job_id = job_id.clone();
        if thread::Builder::new()
            .name(format!("vrising-job-{}", &job_id[..8]))
            .spawn(move || {
                context.update_job(&worker_job_id, |job| {
                    job.status = JobState::Running;
                    job.stage = "Preparing".to_owned();
                    job.progress_percent = 2;
                });
                let result = native
                    .create_vrising(&spec, None, |stage, progress| {
                        context.update_job(&worker_job_id, |job| {
                            job.stage = stage.to_owned();
                            job.progress_percent = progress;
                        });
                    })
                    .map(|value| {
                        context.apply_creation_exposure(value, &spec.name, spec.network_exposure)
                    });
                context.update_job(&worker_job_id, |job| match result {
                    Ok(value) => {
                        job.status = JobState::Complete;
                        job.stage = "Online".to_owned();
                        job.progress_percent = 100;
                        job.result = Some(value);
                    }
                    Err(message) => {
                        job.status = JobState::Failed;
                        job.stage = "Failed".to_owned();
                        job.error = Some(message);
                    }
                });
            })
            .is_err()
        {
            self.finish_job(
                &job_id,
                Err("could not start the V Rising installation job".to_owned()),
                "",
            );
            return Err("could not start the V Rising installation job".to_owned());
        }

        Ok(json!({"job_id": job_id, "reused": false}))
    }

    fn start_valheim_job(
        self: &Arc<Self>,
        spec: ValheimCreateSpec,
        pending: Option<&[String]>,
    ) -> Result<Value, String> {
        let native = Arc::clone(
            self.native
                .as_ref()
                .ok_or_else(|| "the Helix server manager is not configured".to_owned())?,
        );
        let (job_id, _) = self.queue_creation("valheim_create", "valheim:create", pending)?;

        let context = Arc::clone(self);
        let worker_job_id = job_id.clone();
        if thread::Builder::new()
            .name(format!("valheim-job-{}", &job_id[..8]))
            .spawn(move || {
                context.update_job(&worker_job_id, |job| {
                    job.status = JobState::Running;
                    job.stage = "Preparing".to_owned();
                    job.progress_percent = 2;
                });
                let result = native
                    .create_valheim(&spec, None, |stage, progress| {
                        context.update_job(&worker_job_id, |job| {
                            job.stage = stage.to_owned();
                            job.progress_percent = progress;
                        });
                    })
                    .map(|value| {
                        context.apply_creation_exposure(value, &spec.name, spec.network_exposure)
                    });
                context.update_job(&worker_job_id, |job| match result {
                    Ok(value) => {
                        job.status = JobState::Complete;
                        job.stage = "Online".to_owned();
                        job.progress_percent = 100;
                        job.result = Some(value);
                    }
                    Err(message) => {
                        job.status = JobState::Failed;
                        job.stage = "Failed".to_owned();
                        job.error = Some(message);
                    }
                });
            })
            .is_err()
        {
            self.finish_job(
                &job_id,
                Err("could not start the Valheim installation job".to_owned()),
                "",
            );
            return Err("could not start the Valheim installation job".to_owned());
        }

        Ok(json!({"job_id": job_id, "reused": false}))
    }

    fn start_terraria_job(
        self: &Arc<Self>,
        spec: TerrariaCreateSpec,
        pending: Option<&[String]>,
    ) -> Result<Value, String> {
        let native = Arc::clone(
            self.native
                .as_ref()
                .ok_or_else(|| "the Helix server manager is not configured".to_owned())?,
        );
        let (job_id, _) = self.queue_creation("terraria_create", "terraria:create", pending)?;

        let context = Arc::clone(self);
        let worker_job_id = job_id.clone();
        if thread::Builder::new()
            .name(format!("terraria-job-{}", &job_id[..8]))
            .spawn(move || {
                context.update_job(&worker_job_id, |job| {
                    job.status = JobState::Running;
                    job.stage = "Preparing".to_owned();
                    job.progress_percent = 2;
                });
                let result = native
                    .create_terraria(&spec, None, |stage, progress| {
                        context.update_job(&worker_job_id, |job| {
                            job.stage = stage.to_owned();
                            job.progress_percent = progress;
                        });
                    })
                    .map(|value| {
                        context.apply_creation_exposure(value, &spec.name, spec.network_exposure)
                    });
                context.update_job(&worker_job_id, |job| match result {
                    Ok(value) => {
                        job.status = JobState::Complete;
                        job.stage = "Online".to_owned();
                        job.progress_percent = 100;
                        job.result = Some(value);
                    }
                    Err(message) => {
                        job.status = JobState::Failed;
                        job.stage = "Failed".to_owned();
                        job.error = Some(message);
                    }
                });
            })
            .is_err()
        {
            self.finish_job(
                &job_id,
                Err("could not start the Terraria installation job".to_owned()),
                "",
            );
            return Err("could not start the Terraria installation job".to_owned());
        }

        Ok(json!({"job_id": job_id, "reused": false}))
    }

    fn start_palworld_job(
        self: &Arc<Self>,
        spec: PalworldCreateSpec,
        pending: Option<&[String]>,
    ) -> Result<Value, String> {
        let native = Arc::clone(
            self.native
                .as_ref()
                .ok_or_else(|| "the Helix server manager is not configured".to_owned())?,
        );
        let (job_id, _) = self.queue_creation("palworld_create", "palworld:create", pending)?;

        let context = Arc::clone(self);
        let worker_job_id = job_id.clone();
        if thread::Builder::new()
            .name(format!("palworld-job-{}", &job_id[..8]))
            .spawn(move || {
                context.update_job(&worker_job_id, |job| {
                    job.status = JobState::Running;
                    job.stage = "Preparing".to_owned();
                    job.progress_percent = 2;
                });
                let result = native
                    .create_palworld(&spec, None, |stage, progress| {
                        context.update_job(&worker_job_id, |job| {
                            job.stage = stage.to_owned();
                            job.progress_percent = progress;
                        });
                    })
                    .map(|value| {
                        context.apply_creation_exposure(value, &spec.name, spec.network_exposure)
                    });
                context.update_job(&worker_job_id, |job| match result {
                    Ok(value) => {
                        job.status = JobState::Complete;
                        job.stage = "Online".to_owned();
                        job.progress_percent = 100;
                        job.result = Some(value);
                    }
                    Err(message) => {
                        job.status = JobState::Failed;
                        job.stage = "Failed".to_owned();
                        job.error = Some(message);
                    }
                });
            })
            .is_err()
        {
            self.finish_job(
                &job_id,
                Err("could not start the Palworld installation job".to_owned()),
                "",
            );
            return Err("could not start the Palworld installation job".to_owned());
        }

        Ok(json!({"job_id": job_id, "reused": false}))
    }

    fn start_import_job(
        self: &Arc<Self>,
        mut spec: helix_privd::ClientPackReview,
        review_id: Option<String>,
    ) -> Result<Value, String> {
        let native = Arc::clone(
            self.native
                .as_ref()
                .ok_or("Helix server manager unavailable")?,
        );
        let applying = review_id.is_some();
        let (kind, done) = if applying {
            (
                "minecraft_import_apply",
                "Import verified and installed · server still stopped",
            )
        } else {
            ("minecraft_import_review", "Ready for review")
        };
        let (id, _) = self.queue_job(kind, Some("minecraft:import"), None)?;
        let worker = id.clone();
        let context = Arc::clone(self);
        if thread::Builder::new()
            .name(format!("import-{}", &id[..8]))
            .spawn(move || {
                context.update_job(&worker, |job| {
                    job.status = JobState::Running;
                    job.stage = "Checking the uploaded files".to_owned();
                });
                let result = (|| {
                    if applying {
                        native.claim_client_pack(&mut spec.source_path)?;
                    }
                    let result = native.review_client_pack(
                        &spec,
                        review_id.as_deref(),
                        &|stage, percent| {
                            context.report_job_progress(&worker, stage, percent);
                        },
                    );
                    if applying {
                        native.discard_client_pack(&spec.source_path);
                    }
                    result
                })();
                context.finish_job(&worker, result, done);
            })
            .is_err()
        {
            let message = "could not start the import job".to_owned();
            self.finish_job(&id, Err(message.clone()), "");
            return Err(message);
        }
        Ok(json!({"job_id": id, "reused": false}))
    }

    fn start_minecraft_modpack_job(
        self: &Arc<Self>,
        mut spec: MinecraftModpackCreateSpec,
        pending: Option<&[String]>,
    ) -> Result<Value, String> {
        let native = Arc::clone(
            self.native
                .as_ref()
                .ok_or_else(|| "the Helix server manager is not configured".to_owned())?,
        );
        let (job_id, _) =
            self.queue_creation("minecraft_modpack_create", "minecraft:create", pending)?;
        let context = Arc::clone(self);
        let worker_job_id = job_id.clone();
        if thread::Builder::new()
            .name(format!("modpack-job-{}", &job_id[..8]))
            .spawn(move || {
                context.update_job(&worker_job_id, |job| {
                    job.status = JobState::Running;
                    job.stage = match spec.provider {
                        _ if spec.client_import.is_some() => {
                            "Checking the uploaded client pack".to_owned()
                        }
                        helix_privd::ModpackProvider::Curseforge => {
                            "Resolving the selected CurseForge release".to_owned()
                        }
                        helix_privd::ModpackProvider::Modrinth => {
                            "Resolving the selected Modrinth release".to_owned()
                        }
                    };
                    job.progress_percent = 2;
                });
                let claim = spec
                    .client_import
                    .as_mut()
                    .map(|import| native.claim_client_pack(&mut import.source_path))
                    .transpose();
                let result = claim
                    .and_then(|_| {
                        native.create_minecraft_modpack(&spec, |stage, progress| {
                            context.report_job_progress(&worker_job_id, stage, progress);
                        })
                    })
                    .map(|value| {
                        context.apply_creation_exposure(value, &spec.name, spec.network_exposure)
                    });
                if let Some(import) = &spec.client_import {
                    native.discard_client_pack(&import.source_path);
                }
                context.update_job(&worker_job_id, |job| match result {
                    Ok(value) => {
                        job.status = JobState::Complete;
                        job.stage = "Online".to_owned();
                        job.progress_percent = 100;
                        job.result = Some(value);
                    }
                    Err(message) => {
                        job.status = JobState::Failed;
                        job.stage = "Failed and rolled back".to_owned();
                        job.error = Some(message);
                    }
                });
            })
            .is_err()
        {
            self.finish_job(
                &job_id,
                Err("could not start the modpack installation job".to_owned()),
                "",
            );
            return Err("could not start the modpack installation job".to_owned());
        }
        Ok(json!({"job_id": job_id, "reused": false}))
    }

    fn start_marketplace_install_job(
        self: &Arc<Self>,
        instance_id: String,
        project_id: String,
        version_id: Option<String>,
        provider: helix_privd::ModpackProvider,
        restart_server: bool,
    ) -> Result<Value, String> {
        let native = Arc::clone(
            self.native
                .as_ref()
                .ok_or_else(|| "the Helix server manager is not configured".to_owned())?,
        );
        if !instance_id.starts_with("helix:") {
            return Err(
                "marketplace content can be installed only on Helix-owned servers".to_owned(),
            );
        }
        let resource_key = format!("server:{instance_id}");
        let reuse_key = format!(
            "marketplace:{provider:?}:{project_id}:{}:{}",
            version_id.as_deref().unwrap_or("latest-release"),
            restart_server
        );
        let (job_id, reused) = self.queue_job(
            "server_marketplace_install",
            Some(&resource_key),
            Some(&reuse_key),
        )?;
        if reused {
            return Ok(json!({"job_id": job_id, "reused": true}));
        }
        let context = Arc::clone(self);
        let worker_job_id = job_id.clone();
        if thread::Builder::new()
            .name(format!("content-job-{}", &job_id[..8]))
            .spawn(move || {
                context.update_job(&worker_job_id, |job| {
                    job.status = JobState::Running;
                    job.stage = "Resolving compatible content and dependencies".to_owned();
                    job.progress_percent = 5;
                });
                let result = native.install_marketplace_content(
                    &instance_id,
                    &project_id,
                    version_id.as_deref(),
                    provider,
                    restart_server,
                );
                context.finish_job(&worker_job_id, result, "Content installed");
            })
            .is_err()
        {
            self.finish_job(
                &job_id,
                Err("could not start the marketplace install job".to_owned()),
                "",
            );
            return Err("could not start the marketplace install job".to_owned());
        }
        Ok(json!({"job_id": job_id, "reused": false}))
    }

    fn queue_job(
        &self,
        kind: &str,
        resource_key: Option<&str>,
        reuse_key: Option<&str>,
    ) -> Result<(String, bool), String> {
        self.queue_job_inner(kind, resource_key, reuse_key, None)
    }

    fn queue_creation(
        &self,
        kind: &str,
        resource_key: &str,
        pending: Option<&[String]>,
    ) -> Result<(String, bool), String> {
        self.queue_job_inner(kind, Some(resource_key), None, pending)
    }

    fn queue_job_inner(
        &self,
        kind: &str,
        resource_key: Option<&str>,
        reuse_key: Option<&str>,
        pending: Option<&[String]>,
    ) -> Result<(String, bool), String> {
        let _power_gate = self
            .power_gate
            .lock()
            .map_err(|_| "host power coordination failed".to_owned())?;
        if let Some(host) = self.host.as_deref()
            && host.reboot_pending()?
        {
            return Err(
                "a host reboot is scheduled; new background jobs are temporarily unavailable"
                    .to_owned(),
            );
        }
        let job_id = Uuid::new_v4().to_string();
        let now = now_unix_ms();
        let mut jobs = self
            .jobs
            .lock()
            .map_err(|_| "job registry failed".to_owned())?;
        let active_for = |job: &&JobRecord| {
            job.resource_key.as_deref() == resource_key
                && matches!(job.status, JobState::Queued | JobState::Running)
        };
        if reuse_key.is_some()
            && let Some(same) = jobs
                .values()
                .filter(active_for)
                .find(|job| job.reuse_key.as_deref() == reuse_key)
        {
            return Ok((same.id.clone(), true));
        }
        if let Some(resource_key) = resource_key
            && let Some(active) = jobs.values().find(active_for)
        {
            // Server jobs queue on the server's operation lock and say what they
            // wait for; other resources still allow one job at a time.
            if !resource_key.starts_with("server:") {
                return Err(format!(
                    "{} is already running; try again when it finishes",
                    active.kind.replace('_', " ")
                ));
            }
        }
        if let Some(ids) = pending {
            creation_receipts::retain(self.jobs_path.as_deref(), ids, &mut jobs)?;
        }
        if jobs.len() >= MAX_JOBS {
            let oldest_terminal = jobs
                .values()
                .filter(|job| matches!(job.status, JobState::Complete | JobState::Failed))
                .min_by_key(|job| job.updated_at_unix_ms)
                .map(|job| job.id.clone());
            if let Some(id) = oldest_terminal {
                let job = &jobs[&id];
                if job.token_creation {
                    // Refuse eviction if we cannot preserve the outstanding claim.
                    creation_receipts::store(self.jobs_path.as_deref(), job)?;
                }
                jobs.remove(&id);
            } else {
                return Err("too many background jobs are active".to_owned());
            }
        }
        jobs.insert(
            job_id.clone(),
            JobRecord {
                id: job_id.clone(),
                kind: kind.to_owned(),
                status: JobState::Queued,
                stage: "Queued".to_owned(),
                progress_percent: 0,
                created_at_unix_ms: now,
                updated_at_unix_ms: now,
                result: None,
                error: None,
                token_creation: pending.is_some(),
                resource_key: resource_key.map(str::to_owned),
                reuse_key: reuse_key.map(str::to_owned),
            },
        );
        self.persist_jobs(&jobs);
        Ok((job_id, false))
    }

    fn persist_jobs(&self, jobs: &HashMap<String, JobRecord>) {
        let Some(path) = self.jobs_path.as_deref() else {
            return;
        };
        // A preview is ephemeral and can list thousands of private paths.
        // Never serialize it again for every progress update on unrelated jobs.
        let persistent = jobs
            .values()
            .filter(|j| j.kind != "minecraft_import_review")
            .collect::<Vec<_>>();
        let Ok(content) = serde_json::to_vec(&persistent) else {
            return;
        };
        let partial = path.with_extension("json.partial");
        let written = fs::write(&partial, content)
            .and_then(|()| fs::set_permissions(&partial, fs::Permissions::from_mode(0o600)))
            .and_then(|()| fs::rename(&partial, path));
        if let Err(error) = written {
            eprintln!("helix-privd: could not save job records: {error}");
        }
    }

    fn finish_job(&self, job_id: &str, result: Result<Value, String>, success_stage: &str) {
        self.update_job(job_id, |job| match result {
            Ok(value) => {
                job.status = JobState::Complete;
                job.stage = success_stage.to_owned();
                job.progress_percent = 100;
                job.result = Some(value);
            }
            Err(message) => {
                job.status = JobState::Failed;
                job.stage = "Failed".to_owned();
                job.error = Some(message);
            }
        });
    }

    fn job_status(&self, job_id: &str) -> Result<Value, String> {
        if Uuid::parse_str(job_id).is_err() {
            return Err("job ID is invalid".to_owned());
        }
        let jobs = self
            .jobs
            .lock()
            .map_err(|_| "job registry failed".to_owned())?;
        if let Some(job) = jobs.get(job_id) {
            let mut status = to_value(job)?;
            if let Some(record) = status.as_object_mut() {
                record.remove("token_creation");
            }
            return Ok(status);
        }
        creation_receipts::read(self.jobs_path.as_deref(), job_id)
    }

    // Save coarse checkpoints for interrupted-job diagnostics. Avoid rewriting
    // the whole journal for every file, byte counter or readiness check.
    fn report_job_progress(&self, job_id: &str, stage: &str, percent: u8) {
        if let Ok(mut jobs) = self.jobs.lock()
            && let Some(job) = jobs.get_mut(job_id)
            && job.status == JobState::Running
        {
            let percent = percent.min(99);
            let checkpoint = job.progress_percent / 10 != percent / 10
                || (stage.starts_with("Recovery") && !job.stage.starts_with("Recovery"));
            job.stage = stage.to_owned();
            job.progress_percent = percent;
            job.updated_at_unix_ms = now_unix_ms();
            if checkpoint {
                self.persist_jobs(&jobs);
            }
        }
    }

    fn update_job(&self, job_id: &str, update: impl FnOnce(&mut JobRecord)) {
        if let Ok(mut jobs) = self.jobs.lock()
            && let Some(job) = jobs.get_mut(job_id)
        {
            update(job);
            job.updated_at_unix_ms = now_unix_ms();
            self.persist_jobs(&jobs);
        }
    }

    fn start_deploy_job(
        self: &Arc<Self>,
        instance_id: String,
        options: helix_privd::DeployOptions,
    ) -> Result<Value, String> {
        let native = Arc::clone(
            self.native
                .as_ref()
                .ok_or_else(|| "the Helix server manager is not configured".to_owned())?,
        );
        if !instance_id.starts_with("helix:") {
            return Err("deploys are available only for Helix-owned servers".to_owned());
        }
        let resource_key = format!("server:{instance_id}");
        let (job_id, reused) =
            self.queue_job("server_deploy", Some(&resource_key), Some("deploy"))?;
        if reused {
            return Ok(json!({"job_id": job_id, "reused": true}));
        }
        let context = Arc::clone(self);
        let worker_job_id = job_id.clone();
        if thread::Builder::new()
            .name(format!("deploy-job-{}", &job_id[..8]))
            .spawn(move || {
                context.update_job(&worker_job_id, |job| {
                    job.status = JobState::Running;
                    job.stage = "Preparing the deploy".to_owned();
                    job.progress_percent = 1;
                });
                let result =
                    native.deploy_pending_changes(&instance_id, &options, |stage, percent| {
                        context.update_job(&worker_job_id, |job| {
                            job.stage = stage.to_owned();
                            job.progress_percent = percent;
                        });
                    });
                context.finish_job(&worker_job_id, result, "Deployed and online");
            })
            .is_err()
        {
            self.finish_job(
                &job_id,
                Err("could not start the deploy job".to_owned()),
                "",
            );
            return Err("could not start the deploy job".to_owned());
        }
        Ok(json!({"job_id": job_id, "reused": false}))
    }
}

/// Reads saved job records. Jobs that were running when the broker stopped are
/// marked failed, because their thread is gone.
#[cfg(target_os = "linux")]
fn load_jobs(path: Option<&Path>) -> HashMap<String, JobRecord> {
    let Some(path) = path else {
        return HashMap::new();
    };
    let Ok(content) = fs::read(path) else {
        return HashMap::new();
    };
    let Ok(records) = serde_json::from_slice::<Vec<JobRecord>>(&content) else {
        eprintln!("helix-privd: saved job records were unreadable and were ignored");
        return HashMap::new();
    };
    let now = now_unix_ms();
    records
        .into_iter()
        .filter(|job| Uuid::parse_str(&job.id).is_ok())
        .take(MAX_JOBS)
        .map(|mut job| {
            if matches!(job.status, JobState::Queued | JobState::Running) {
                let stage = std::mem::replace(&mut job.stage, "Failed".to_owned());
                job.status = JobState::Failed;
                job.error = Some(format!(
                    "Helix restarted while this job was at \"{stage}\". Check the server before trying again"
                ));
                job.updated_at_unix_ms = now;
            }
            (job.id.clone(), job)
        })
        .collect()
}

#[cfg(target_os = "linux")]
fn server_action_completion_stage(
    action: helix_privd::ServerAction,
    result: &Result<Value, String>,
) -> &'static str {
    if matches!(action, helix_privd::ServerAction::Update) {
        if result
            .as_ref()
            .is_ok_and(|value| value["detail"]["already_current"] == true)
        {
            return "Already current";
        }
        if result
            .as_ref()
            .is_ok_and(|value| value["detail"]["runtime_validation_performed"] == true)
        {
            return "Update installed and verified";
        }
        return "Update staged; first start not verified";
    }
    match action {
        helix_privd::ServerAction::Start | helix_privd::ServerAction::Restart => "Online",
        helix_privd::ServerAction::Stop => "Stopped",
        helix_privd::ServerAction::Kill => "Killed",
        helix_privd::ServerAction::Backup => "Backup ready",
        helix_privd::ServerAction::Update => unreachable!(),
    }
}

#[cfg(target_os = "linux")]
fn only_player_counts_unverified(preflight: &Value) -> bool {
    preflight["active_players"] == 0
        && preflight["active_jobs_total"] == 0
        && preflight["blockers"].as_array().is_some_and(|blockers| {
            !blockers.is_empty()
                && blockers
                    .iter()
                    .all(|blocker| blocker["code"] == "player_status_unverified")
        })
}

#[cfg(target_os = "linux")]
fn collect_active_players(
    servers: Vec<AmpServer>,
    manager: &str,
    active_players: &mut u64,
    active_server_count: &mut u64,
    active_servers: &mut Vec<Value>,
    unverified_server_count: &mut u64,
    unverified_servers: &mut Vec<Value>,
) {
    for server in servers {
        if !server.player_count_verified {
            *unverified_server_count = unverified_server_count.saturating_add(1);
            if unverified_servers.len() < 32 {
                unverified_servers.push(json!({
                    "instance_id": server.id.as_str(),
                    "name": server.name.as_str(),
                    "manager": manager,
                    "reported_status": server.status.as_str(),
                    "issue_code": "player_count_unverified"
                }));
            }
        }
        if server.players_online > 0 {
            *active_players = active_players.saturating_add(server.players_online);
            *active_server_count = active_server_count.saturating_add(1);
            if active_servers.len() < 32 {
                active_servers.push(json!({
                    "instance_id": server.id.as_str(),
                    "name": server.name.as_str(),
                    "manager": manager,
                    "players_online": server.players_online
                }));
            }
        }
    }
}

#[cfg(target_os = "linux")]
fn append_player_status_blockers(
    blockers: &mut Vec<Value>,
    active_players: u64,
    unverified_server_count: u64,
) {
    if active_players > 0 {
        blockers.push(json!({
            "code": "players_online",
            "message": "Players are currently connected to one or more game servers."
        }));
    }
    if unverified_server_count > 0 {
        blockers.push(json!({
            "code": "player_status_unverified",
            "message": "One or more game servers did not provide a trustworthy player count."
        }));
    }
}

#[cfg(target_os = "linux")]
fn collect_amp_inventory_issues(
    issue_count: u64,
    issues: Vec<AmpInventoryIssue>,
    unverified_server_count: &mut u64,
    unverified_servers: &mut Vec<Value>,
) {
    *unverified_server_count = unverified_server_count.saturating_add(issue_count);
    for issue in issues {
        if unverified_servers.len() >= 32 {
            break;
        }
        unverified_servers.push(json!({
            "instance_id": issue.instance_id,
            "name": issue.instance_name,
            "manager": "amp_import",
            "reported_status": "inventory_invalid",
            "issue_code": issue.code,
            "message": issue.message
        }));
    }
}

#[cfg(target_os = "linux")]
fn amp_inventory_health(result: Option<Result<AmpInventory, String>>) -> Value {
    let Some(result) = result else {
        return json!({
            "manager": "amp_import",
            "configured": false,
            "status": "not_configured",
            "server_count": 0,
            "unverified_instance_count": 0,
            "issues": [],
            "issues_truncated": false,
            "error": null
        });
    };
    let inventory = match result {
        Ok(inventory) => inventory,
        Err(_) => {
            return json!({
                "manager": "amp_import",
                "configured": true,
                "status": "unavailable",
                "server_count": 0,
                "unverified_instance_count": 0,
                "issues": [],
                "issues_truncated": false,
                "error": {
                    "code": "amp_inventory_unavailable",
                    "message": "Helix could not load the AMP compatibility inventory."
                }
            });
        }
    };
    let server_count = inventory.servers.len();
    let unverified_player_counts = inventory
        .servers
        .iter()
        .filter(|server| !server.player_count_verified)
        .count();
    let unverified_instance_count = inventory
        .issue_count
        .saturating_add(u64::try_from(unverified_player_counts).unwrap_or(u64::MAX));
    let mut issues = inventory
        .issues
        .into_iter()
        .map(|issue| {
            json!({
                "code": issue.code,
                "instance_id": issue.instance_id,
                "instance_name": issue.instance_name,
                "message": issue.message
            })
        })
        .collect::<Vec<_>>();
    for server in inventory
        .servers
        .into_iter()
        .filter(|server| !server.player_count_verified)
    {
        if issues.len() >= 64 {
            break;
        }
        issues.push(json!({
            "code": "player_count_unverified",
            "instance_id": server.id,
            "instance_name": server.instance_name,
            "message": "AMP did not provide a trustworthy player count for this Minecraft instance."
        }));
    }
    json!({
        "manager": "amp_import",
        "configured": true,
        "status": if unverified_instance_count == 0 { "healthy" } else { "degraded" },
        "server_count": server_count,
        "unverified_instance_count": unverified_instance_count,
        "issues_truncated": unverified_instance_count > issues.len() as u64,
        "issues": issues,
        "error": null
    })
}

#[cfg(target_os = "linux")]
fn append_game_port_mappings(mappings: &mut Vec<GamePortMapping>, servers: Vec<AmpServer>) {
    mappings.extend(servers.into_iter().filter_map(|server| {
        let port = server.game_port?;
        Some(game_port_mapping_from_server(&server, port))
    }));
}

#[cfg(target_os = "linux")]
fn game_port_mapping_from_server(server: &AmpServer, port: u16) -> GamePortMapping {
    let (protocol, extra_ports) = exposure_ports(
        if server.software.eq_ignore_ascii_case("pumpkin") {
            "pumpkin"
        } else {
            server.kind
        },
        port,
        server.query_port,
        None,
    );
    GamePortMapping {
        instance_id: server.id.clone(),
        name: server.name.clone(),
        manager: server.manager.to_owned(),
        port,
        running: server.panel_running,
        extra_ports,
        protocol,
        kind: if server.software.eq_ignore_ascii_case("pumpkin") {
            "pumpkin"
        } else {
            server.kind
        }
        .to_owned(),
    }
}

#[cfg(target_os = "linux")]
fn game_port_mapping_from_create(
    instance_id: String,
    server_name: &str,
    port: u16,
    value: &Value,
) -> GamePortMapping {
    let kind = value
        .get("kind")
        .and_then(Value::as_str)
        .unwrap_or("minecraft");
    let query_port = value
        .get("query_port")
        .and_then(Value::as_u64)
        .and_then(|port| u16::try_from(port).ok());
    let aux_port = value
        .get("aux_port")
        .and_then(Value::as_u64)
        .and_then(|port| u16::try_from(port).ok());
    let (protocol, extra_ports) = exposure_ports(
        if value["software"] == "pumpkin" {
            "pumpkin"
        } else {
            kind
        },
        port,
        query_port,
        aux_port,
    );
    GamePortMapping {
        instance_id,
        name: server_name.to_owned(),
        manager: "helix".to_owned(),
        port,
        running: true,
        extra_ports,
        protocol,
        kind: if value["software"] == "pumpkin" {
            "pumpkin"
        } else {
            kind
        }
        .to_owned(),
    }
}

#[cfg(target_os = "linux")]
fn main() -> Result<(), Box<dyn Error>> {
    if !rustix::process::geteuid().is_root() {
        return Err("helix-privd must run as root behind its protected Unix socket".into());
    }
    let args = Args::parse();
    let config = load_config(&args.config)?;
    if args.finalize_pending_update {
        let updater = HelixUpdateManager::new(
            config.helix_update,
            config.host_control,
            config
                .native
                .as_ref()
                .map(|native| native.state_root.clone()),
        )
        .map_err(io::Error::other)?;
        return updater.finalize_pending().map(|_| ()).map_err(|error| {
            eprintln!("Helix release finalize failed: {error}");
            io::Error::other(error).into()
        });
    }
    if let Some(schedule_id) = args.trigger_recurring_reboot {
        let result = BrokerClient::new(config.socket.clone())
            .request(&BrokerRequest::ExecuteRecurringHostReboot { schedule_id })?;
        eprintln!(
            "Helix accepted the recurring reboot safety-gate request: {}",
            result["operation_id"].as_str().unwrap_or("unknown")
        );
        return Ok(());
    }
    if let Some(schedule_id) = args.trigger_docker_cleanup {
        let result = BrokerClient::new(config.socket.clone())
            .request(&BrokerRequest::ExecuteRecurringDockerCleanup { schedule_id })?;
        eprintln!(
            "Helix accepted the scheduled Docker cleanup job: {}",
            result["job_id"].as_str().unwrap_or("unknown")
        );
        return Ok(());
    }
    let socket_parent = config
        .socket
        .parent()
        .ok_or("the broker socket must have a parent directory")?;
    if !socket_parent.is_absolute() {
        return Err("the broker socket path must be absolute".into());
    }
    fs::create_dir_all(socket_parent)?;
    if config.socket.exists() {
        match std::os::unix::net::UnixStream::connect(&config.socket) {
            Ok(_) => return Err("another helix-privd process is already listening".into()),
            Err(_) => fs::remove_file(&config.socket)?,
        }
    }
    // A folder that was removed later (for example an uninstalled AMP) must not stop the
    // whole broker; skip it with a warning. Unsafe folders are still refused below.
    let managed_roots = existing_roots(&config.managed_roots, "managed root")?;
    let analysis_roots = existing_roots(&configured_analysis_roots(&config), "analysis root")?;
    let storage = StorageAnalysisManager::new(analysis_roots).map_err(io::Error::other)?;
    let files = FileManager::new(managed_roots.clone()).map_err(io::Error::other)?;
    let amp = config
        .amp_credentials
        .as_deref()
        .map(AmpClient::from_file)
        .transpose()
        .map_err(io::Error::other)?
        .map(Arc::new);
    let native_state_root = config
        .native
        .as_ref()
        .map(|native| native.state_root.clone());
    let jobs_path = native_state_root
        .as_ref()
        .map(|root| root.join("jobs.json"));
    let jobs = load_jobs(jobs_path.as_deref());
    let native = config
        .native
        .map(|mut native| {
            apply_custom_artifact_root_defaults(&mut native, &managed_roots);
            native
        })
        .map(|native| {
            NativeManager::new(native).map(|manager| match &amp {
                Some(amp) => manager.with_amp(Arc::clone(amp)),
                None => manager,
            })
        })
        .transpose()
        .map_err(io::Error::other)?
        .map(Arc::new);
    let helix_update = HelixUpdateManager::new(
        config.helix_update,
        config.host_control.clone(),
        native_state_root,
    )
    .map_err(io::Error::other)?;
    let host = Some(Arc::new(
        HostControl::new(config.host_control).map_err(io::Error::other)?,
    ));
    let network = NetworkManager::new(config.network).map_err(io::Error::other)?;
    let packages = PackageManager::new(config.packages).map_err(io::Error::other)?;
    let hook_installer =
        Arc::new(HookInstaller::new(config.hook_installer).map_err(io::Error::other)?);
    let hub = match Hub::new(config.hub) {
        Ok(hub) => Some(Arc::new(hub)),
        Err(error) => {
            eprintln!("helix-privd: machine hub disabled: {error}");
            None
        }
    };
    let context = Arc::new(BrokerContext {
        files,
        storage,
        amp,
        native,
        host,
        network,
        packages,
        helix_update,
        hook_installer,
        hub,
        power_gate: Mutex::new(()),
        jobs: Mutex::new(jobs),
        jobs_path,
    });

    if let Some(native) = context.native.clone() {
        // One player-count sample a minute, on the minute.
        thread::spawn(move || {
            loop {
                let wait = 60 - (now_unix_ms() / 1_000) % 60;
                thread::sleep(Duration::from_secs(wait));
                native.sample_player_counts();
            }
        });
    }
    if let Some(native) = context.native.clone() {
        // Empty expired backup trash shortly after startup, then hourly.
        thread::spawn(move || {
            thread::sleep(Duration::from_secs(120));
            loop {
                native.sweep_backup_trash();
                thread::sleep(Duration::from_secs(60 * 60));
            }
        });
    }

    let listener = UnixListener::bind(&config.socket)?;
    fs::set_permissions(&config.socket, fs::Permissions::from_mode(0o660))?;
    let active = Arc::new(AtomicUsize::new(0));
    eprintln!("helix-privd ready on {}", config.socket.display());
    for stream in listener.incoming() {
        let Ok(mut stream) = stream else {
            continue;
        };
        if active.fetch_add(1, Ordering::AcqRel) >= MAX_CONNECTIONS {
            active.fetch_sub(1, Ordering::AcqRel);
            let response = BrokerResponse::failure("broker_busy", "The host broker is busy.");
            if let Ok(body) = serde_json::to_vec(&response) {
                let _ = write_frame(&mut stream, &body);
            }
            continue;
        }
        let context = Arc::clone(&context);
        let active = Arc::clone(&active);
        thread::spawn(move || {
            let _guard = ConnectionGuard(active);
            let _ = stream.set_read_timeout(Some(Duration::from_secs(10)));
            let _ = stream.set_write_timeout(Some(Duration::from_secs(35)));
            let response = match read_frame(&mut stream)
                .ok()
                .and_then(|body| serde_json::from_slice::<BrokerRequest>(&body).ok())
            {
                Some(request) => context.dispatch(request),
                None => {
                    BrokerResponse::failure("invalid_request", "The broker request is invalid.")
                }
            };
            if let Ok(body) = serde_json::to_vec(&response) {
                let _ = write_frame(&mut stream, &body);
            }
        });
    }
    Ok(())
}

#[cfg(target_os = "linux")]
fn apply_custom_artifact_root_defaults(native: &mut NativeConfig, managed_roots: &[PathBuf]) {
    if !native.custom_artifact_roots.is_empty() {
        return;
    }
    native.custom_artifact_roots.extend(
        managed_roots
            .iter()
            .filter(|root| native::custom_artifact_root_is_safe(root))
            .cloned(),
    );
}

#[cfg(target_os = "linux")]
struct ConnectionGuard(Arc<AtomicUsize>);

#[cfg(target_os = "linux")]
impl Drop for ConnectionGuard {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::AcqRel);
    }
}

#[cfg(target_os = "linux")]
fn to_value(value: impl Serialize) -> Result<Value, String> {
    serde_json::to_value(value).map_err(|_| "the broker could not encode its response".to_owned())
}

#[cfg(target_os = "linux")]
fn load_config(path: &Path) -> Result<BrokerConfig, Box<dyn Error>> {
    use std::os::unix::fs::MetadataExt as _;

    if !path.is_absolute() {
        return Err("the broker config path must be absolute".into());
    }
    let metadata = fs::metadata(path)?;
    if metadata.uid() != 0 || metadata.mode() & 0o077 != 0 {
        return Err("the broker config must be root-owned and inaccessible to other users".into());
    }
    if metadata.len() > 64 * 1024 {
        return Err("the broker config is too large".into());
    }
    let config: BrokerConfig = serde_json::from_slice(&fs::read(path)?)?;
    if !config.socket.is_absolute()
        || config.managed_roots.is_empty()
        || config.managed_roots.len() > MAX_CONFIGURED_ROOTS
        || config.analysis_roots.len() > MAX_CONFIGURED_ROOTS
        || config.managed_roots.iter().any(|root| !root.is_absolute())
        || config.analysis_roots.iter().any(|root| !root.is_absolute())
        || config
            .amp_credentials
            .as_ref()
            .is_some_and(|credentials| !credentials.is_absolute())
        || config.native.as_ref().is_some_and(|native| {
            !native.state_root.is_absolute()
                || !native.instance_root.is_absolute()
                || !native.backup_root.is_absolute()
                || !native.docker_binary.is_absolute()
        })
    {
        return Err(
            "broker paths must be absolute and at least one managed root is required".into(),
        );
    }
    Ok(config)
}

#[cfg(target_os = "linux")]
/// Drops configured roots that no longer exist, keeping every other error for the strict checks.
fn existing_roots(roots: &[PathBuf], label: &str) -> io::Result<Vec<PathBuf>> {
    let kept = roots
        .iter()
        .filter(|root| match fs::symlink_metadata(root) {
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                eprintln!(
                    "helix-privd: {label} {} no longer exists; skipping it. Remove it from the broker config to silence this.",
                    root.display()
                );
                false
            }
            _ => true,
        })
        .cloned()
        .collect::<Vec<_>>();
    if kept.is_empty() && !roots.is_empty() {
        return Err(io::Error::other(format!(
            "none of the configured {label}s exist"
        )));
    }
    Ok(kept)
}

#[cfg(target_os = "linux")]
fn configured_analysis_roots(config: &BrokerConfig) -> Vec<PathBuf> {
    if config.analysis_roots.is_empty() {
        config.managed_roots.clone()
    } else {
        config.analysis_roots.clone()
    }
}

#[cfg(target_os = "linux")]
fn problem_code(message: &str) -> &'static str {
    let lower = message.to_ascii_lowercase();
    if lower.contains("outside a managed") || lower.contains("intentionally unavailable") {
        "path_restricted"
    } else if lower.contains("does not exist") {
        "not_found"
    } else if lower.contains("already exists")
        || lower.contains("already in use")
        || lower.contains("already in progress")
    {
        "conflict"
    } else if lower.contains("unavailable")
        || lower.contains("did not become reachable")
        || lower.contains("did not open port")
    {
        "dependency_unavailable"
    } else {
        "operation_failed"
    }
}

#[cfg(target_os = "linux")]
fn now_unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis()
        .try_into()
        .unwrap_or(u64::MAX)
}

#[cfg(not(target_os = "linux"))]
fn main() {
    eprintln!("helix-privd is only available on Linux");
    std::process::exit(1);
}

#[cfg(all(target_os = "linux", test))]
mod tests {
    use super::*;

    #[test]
    fn repeated_amp_failures_back_off_and_log_once() {
        let gate = AmpListGate {
            state: Mutex::new(AmpListState::default()),
        };
        let start = Instant::now();
        assert!(gate.should_try(start));
        assert!(gate.failed("invalid instance list", start));
        assert!(!gate.should_try(start + Duration::from_secs(2)));
        assert!(gate.should_try(start + AMP_FAILURE_BACKOFF));
        assert!(!gate.failed("invalid instance list", start + Duration::from_secs(20)));
        assert!(gate.failed("connection refused", start + Duration::from_secs(40)));
        assert!(gate.failed(
            "connection refused",
            start + Duration::from_secs(40) + AMP_REPEAT_LOG_INTERVAL
        ));
        gate.succeeded();
        assert!(gate.should_try(start + Duration::from_secs(41)));
        assert!(gate.failed("connection refused", start + Duration::from_secs(42)));
    }

    fn context() -> BrokerContext {
        let root = tempfile::tempdir().unwrap().keep();
        let network = NetworkManager::new(NetworkConfig {
            state_root: root.join("network-state"),
            ..NetworkConfig::default()
        })
        .unwrap();
        BrokerContext {
            files: FileManager::new(vec![root.clone()]).unwrap(),
            storage: StorageAnalysisManager::new(vec![root.clone()]).unwrap(),
            amp: None,
            native: None,
            host: None,
            network,
            packages: PackageManager::new(PackageConfig::default()).unwrap(),
            helix_update: HelixUpdateManager::new(
                HelixUpdateConfig {
                    state_root: root.join("updates"),
                    ..HelixUpdateConfig::default()
                },
                HostControlConfig::default(),
                Some(root.join("docker-cli")),
            )
            .unwrap(),
            hook_installer: Arc::new(HookInstaller::new(HookInstallerConfig::default()).unwrap()),
            hub: None,
            power_gate: Mutex::new(()),
            jobs: Mutex::new(HashMap::new()),
            jobs_path: None,
        }
    }

    #[test]
    fn token_creations_survive_eviction_restart_and_unrelated_creations() {
        let temp = tempfile::tempdir().unwrap();
        let mut broker = context();
        let path = temp.path().join("jobs.json");
        broker.jobs_path = Some(path.clone());
        let server = format!("helix:{}", Uuid::new_v4());
        let (id, _) = broker
            .queue_creation("minecraft_create", "minecraft:create", Some(&[]))
            .unwrap();
        broker.finish_job(
            &id,
            Ok(json!({"instance_id":server,"secret":"must not persist in receipt"})),
            "Done",
        );
        let (failed, _) = broker
            .queue_creation(
                "minecraft_create",
                "minecraft:create",
                Some(std::slice::from_ref(&id)),
            )
            .unwrap();
        broker.finish_job(&failed, Err("private error".into()), "");
        // Make eviction order deterministic even when jobs share a timestamp.
        for job in broker.jobs.lock().unwrap().values_mut() {
            job.updated_at_unix_ms = 1;
        }
        for _ in 0..MAX_JOBS {
            let (other, _) = broker.queue_job("server_backup", None, None).unwrap();
            broker.finish_job(&other, Ok(json!({})), "Done");
        }
        let reloaded = load_jobs(Some(&path));
        assert!(!reloaded.contains_key(&id) && !reloaded.contains_key(&failed));
        let mut restarted = context();
        restarted.jobs_path = Some(path);
        restarted.jobs = Mutex::new(reloaded);
        let saved = temp.path().join("creation-receipts").join(&id);
        let original = fs::read(&saved).unwrap();
        assert!(!String::from_utf8_lossy(&original).contains("secret"));
        fs::write(&saved, b"{}").unwrap();
        assert!(restarted.job_status(&id).is_err());
        fs::write(&saved, original).unwrap();
        let status = restarted.job_status(&id).unwrap();
        assert_eq!(status["result"], json!({"instance_id":server}));
        assert_eq!(status["kind"], "minecraft_create");
        assert_eq!(status["status"], "complete");
        let failure = restarted.job_status(&failed).unwrap();
        assert_eq!(failure["status"], "failed");
        assert!(!failure.to_string().contains("private error"));
        assert!(restarted.job_status("../jobs").is_err());
        let (next, _) = restarted
            .queue_creation(
                "minecraft_create",
                "minecraft:create",
                Some(std::slice::from_ref(&id)),
            )
            .unwrap();
        assert_eq!(restarted.job_status(&id).unwrap(), status);
        assert!(restarted.job_status(&failed).is_err());
        restarted.finish_job(&next, Err("cancelled".into()), "");
        restarted
            .queue_creation("minecraft_create", "minecraft:create", Some(&[]))
            .unwrap();
        assert!(restarted.job_status(&id).is_err());
    }

    #[test]
    fn failed_receipt_write_keeps_the_claim_in_history() {
        let temp = tempfile::tempdir().unwrap();
        let mut broker = context();
        broker.jobs_path = Some(temp.path().join("jobs.json"));
        let (id, _) = broker
            .queue_creation("minecraft_create", "minecraft:create", Some(&[]))
            .unwrap();
        broker.finish_job(&id, Err("fixture".into()), "");
        for _ in 1..MAX_JOBS {
            broker.queue_job("other", None, None).unwrap();
        }
        let dir = temp.path().join("creation-receipts");
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o755)).unwrap();
        assert!(broker.queue_job("other", None, None).is_err());
        assert_eq!(broker.job_status(&id).unwrap()["status"], "failed");
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o700)).unwrap();
        broker.queue_job("other", None, None).unwrap();
        assert_eq!(broker.job_status(&id).unwrap()["status"], "failed");
    }

    #[test]
    fn only_progress_checkpoints_are_saved_and_late_reports_are_ignored() {
        let temporary = tempfile::tempdir().unwrap();
        let path = temporary.path().join("jobs.json");
        let mut context = context();
        context.jobs_path = Some(path.clone());
        let (id, _) = context.queue_job("server_update", None, None).unwrap();
        context.update_job(&id, |job| job.status = JobState::Running);
        context.report_job_progress(&id, "Writing the safety backup", 60);
        let running = fs::read(&path).unwrap();
        assert_eq!(load_jobs(Some(&path))[&id].progress_percent, 60);
        context.report_job_progress(&id, "Checking the safety backup", 66);
        let status = context.job_status(&id).unwrap();
        assert_eq!(status["stage"], "Checking the safety backup");
        assert_eq!(status["progress_percent"], 66);
        assert_eq!(fs::read(&path).unwrap(), running);
        context.report_job_progress(&id, "Second startup check", 93);
        context.report_job_progress(&id, "Recovery · restoring backup", 98);
        assert_eq!(load_jobs(Some(&path))[&id].progress_percent, 98);
        context.report_job_progress(&id, "Finishing", 100);
        assert_eq!(context.job_status(&id).unwrap()["progress_percent"], 99);
        context.finish_job(&id, Ok(json!({})), "Done");
        context.report_job_progress(&id, "Late report", 30);
        assert_eq!(context.job_status(&id).unwrap()["stage"], "Done");
        assert_eq!(load_jobs(Some(&path))[&id].progress_percent, 100);
    }

    #[test]
    fn saved_jobs_survive_a_restart_and_running_ones_are_marked_failed() {
        let temporary = tempfile::tempdir().unwrap();
        let path = temporary.path().join("jobs.json");
        let running = Uuid::new_v4().to_string();
        let done = Uuid::new_v4().to_string();
        let record = |id: &str, status: &str, stage: &str| {
            json!({
                "id": id, "kind": "server_deploy", "status": status, "stage": stage,
                "progress_percent": 50, "created_at_unix_ms": 1, "updated_at_unix_ms": 2,
                "result": null, "error": null
            })
        };
        fs::write(
            &path,
            serde_json::to_vec(&json!([
                record(&running, "running", "Installing 2 staged changes"),
                record(&done, "complete", "Deployed and online"),
                record("not-a-uuid", "complete", "x")
            ]))
            .unwrap(),
        )
        .unwrap();
        let jobs = load_jobs(Some(&path));
        assert_eq!(jobs.len(), 2);
        let interrupted = &jobs[&running];
        assert_eq!(interrupted.status, JobState::Failed);
        assert!(
            interrupted
                .error
                .as_deref()
                .unwrap()
                .contains("Installing 2 staged changes")
        );
        assert_eq!(jobs[&done].status, JobState::Complete);
        assert!(load_jobs(Some(&temporary.path().join("missing.json"))).is_empty());
    }

    #[test]
    fn update_completion_stage_distinguishes_staged_from_runtime_verified() {
        let stopped = Ok(json!({
            "detail": {
                "already_current": false,
                "runtime_validation_performed": false
            }
        }));
        let running = Ok(json!({
            "detail": {
                "already_current": false,
                "runtime_validation_performed": true
            }
        }));
        let current = Ok(json!({
            "detail": {
                "already_current": true,
                "runtime_validation_performed": false
            }
        }));

        assert_eq!(
            server_action_completion_stage(helix_privd::ServerAction::Update, &stopped),
            "Update staged; first start not verified"
        );
        assert_eq!(
            server_action_completion_stage(helix_privd::ServerAction::Update, &running),
            "Update installed and verified"
        );
        assert_eq!(
            server_action_completion_stage(helix_privd::ServerAction::Update, &current),
            "Already current"
        );
    }

    #[test]
    fn active_resource_jobs_are_reused_only_for_the_same_request() {
        let context = context();
        let (first, reused) = context
            .queue_job(
                "server_restart",
                Some("server:helix:test"),
                Some("action:restart"),
            )
            .unwrap();
        assert!(!reused);
        let (second, reused) = context
            .queue_job(
                "server_restart",
                Some("server:helix:test"),
                Some("action:restart"),
            )
            .unwrap();
        assert!(reused);
        assert_eq!(first, second);
        // A different job for the same server waits in line instead of failing.
        let (queued, reused) = context
            .queue_job(
                "server_stop",
                Some("server:helix:test"),
                Some("action:stop"),
            )
            .unwrap();
        assert!(!reused);
        assert_ne!(first, queued);
        context.finish_job(&first, Ok(json!({"online": true})), "Online");
        context.finish_job(&queued, Ok(json!({"online": false})), "Stopped");
        let (third, reused) = context
            .queue_job(
                "server_stop",
                Some("server:helix:test"),
                Some("action:stop"),
            )
            .unwrap();
        assert!(!reused);
        assert_ne!(queued, third);
        // Host-wide resources still run one job at a time and name it.
        context
            .queue_job("system_package_apply", Some("system:packages"), None)
            .unwrap();
        let refused = context
            .queue_job("helix_release_apply", Some("system:packages"), None)
            .unwrap_err();
        assert!(refused.contains("system package apply"), "{refused}");
    }

    #[test]
    fn kill_can_queue_beside_stop_but_not_beside_backup() {
        let context = context();
        let (stop, reused) = context
            .queue_job(
                "server_stop",
                Some("server:helix:test"),
                Some("action:stop"),
            )
            .unwrap();
        assert!(!reused);
        context
            .reject_kill_during_mutating_job("helix:test")
            .expect("stop should not block kill");
        let (kill, reused) = context
            .queue_job(
                "server_kill",
                Some("server:helix:test:kill"),
                Some("action:kill"),
            )
            .unwrap();
        assert!(!reused);
        assert_ne!(stop, kill);
        context.finish_job(&kill, Ok(json!({"forced": true})), "Killed");
        context.finish_job(&stop, Ok(json!({"online": false})), "Stopped");

        let _backup = context
            .queue_job(
                "server_backup",
                Some("server:helix:test"),
                Some("action:backup"),
            )
            .unwrap();
        let error = context
            .reject_kill_during_mutating_job("helix:test")
            .expect_err("backup should block kill");
        assert!(error.contains("backup"));
    }

    #[test]
    fn kill_completion_stage_is_distinct_from_stop() {
        assert_eq!(
            server_action_completion_stage(helix_privd::ServerAction::Kill, &Ok(json!({}))),
            "Killed"
        );
        assert_eq!(
            server_action_completion_stage(helix_privd::ServerAction::Stop, &Ok(json!({}))),
            "Stopped"
        );
    }

    #[test]
    fn manual_reboot_can_acknowledge_unknown_counts_but_not_other_blockers() {
        let mut preflight = json!({
            "active_players": 0, "active_jobs_total": 0,
            "blockers": [{"code": "player_status_unverified"}]
        });
        assert!(only_player_counts_unverified(&preflight));
        preflight["active_players"] = json!(1);
        assert!(!only_player_counts_unverified(&preflight));
        preflight["active_players"] = json!(0);
        preflight["active_jobs_total"] = json!(1);
        assert!(!only_player_counts_unverified(&preflight));
        preflight["active_jobs_total"] = json!(0);
        preflight["blockers"] = json!([{"code": "amp_player_status_unavailable"}]);
        assert!(!only_player_counts_unverified(&preflight));
        preflight["blockers"] = json!([]);
        assert!(!only_player_counts_unverified(&preflight));
        assert!(!only_player_counts_unverified(&Value::Null));
    }

    #[test]
    fn reboot_preflight_blocks_active_jobs_and_reports_a_bounded_reason() {
        let context = context();
        assert_eq!(
            context.host_reboot_preflight().unwrap()["can_schedule"],
            true
        );
        let (job_id, reused) = context
            .queue_job(
                "server_backup",
                Some("server:helix:test"),
                Some("action:backup"),
            )
            .unwrap();
        assert!(!reused);
        let preflight = context.host_reboot_preflight().unwrap();
        assert_eq!(preflight["can_schedule"], false);
        assert_eq!(preflight["active_jobs_total"], 1);
        assert_eq!(preflight["active_jobs"][0]["job_id"], job_id);
        assert_eq!(preflight["blockers"][0]["code"], "jobs_running");
    }

    #[test]
    fn legacy_broker_config_gets_backward_compatible_host_network_and_package_defaults() {
        let config: BrokerConfig = serde_json::from_value(json!({
            "socket": "/run/helix/privd.sock",
            "amp_credentials": null,
            "managed_roots": ["/srv"],
            "native": null
        }))
        .unwrap();
        assert_eq!(config.host_control.dashboard_container, "server-dashboard");
        assert_eq!(
            config.host_control.gateway_container,
            "server-dashboard-gateway"
        );
        assert_eq!(
            config.network.state_root,
            PathBuf::from("/var/lib/helix/network")
        );
        assert_eq!(
            config.packages.apt_get_binary,
            PathBuf::from("/usr/bin/apt-get")
        );
        assert!(config.analysis_roots.is_empty());
        assert_eq!(
            configured_analysis_roots(&config),
            vec![PathBuf::from("/srv")]
        );
    }

    #[test]
    fn removed_storage_folders_are_skipped_instead_of_stopping_the_broker() {
        let temp = tempfile::tempdir().unwrap();
        let kept = temp.path().to_path_buf();
        let gone = temp.path().join("amp-was-uninstalled");
        let roots = existing_roots(&[gone.clone(), kept.clone()], "managed root").unwrap();
        assert_eq!(roots, vec![kept]);
        assert!(existing_roots(&[gone], "managed root").is_err());
    }

    #[test]
    fn analysis_roots_are_separate_from_writable_file_roots() {
        let config: BrokerConfig = serde_json::from_value(json!({
            "socket": "/run/helix/privd.sock",
            "amp_credentials": null,
            "managed_roots": ["/srv/storage"],
            "analysis_roots": ["/"],
            "native": null
        }))
        .unwrap();

        assert_eq!(config.managed_roots, vec![PathBuf::from("/srv/storage")]);
        assert_eq!(config.analysis_roots, vec![PathBuf::from("/")]);
        assert_eq!(configured_analysis_roots(&config), vec![PathBuf::from("/")]);
    }

    #[test]
    fn broad_browse_roots_never_become_custom_executable_roots() {
        let temporary = tempfile::tempdir().unwrap();
        let storage = temporary.path().join("storage");
        fs::create_dir(&storage).unwrap();
        let mut native: NativeConfig = serde_json::from_value(json!({
            "state_root": temporary.path().join("state"),
            "instance_root": temporary.path().join("instances"),
            "backup_root": temporary.path().join("backups"),
            "docker_binary": "/usr/bin/docker"
        }))
        .unwrap();

        apply_custom_artifact_root_defaults(&mut native, &[PathBuf::from("/"), storage.clone()]);
        assert_eq!(native.custom_artifact_roots, vec![storage]);
    }

    #[test]
    fn running_server_without_a_player_query_is_not_treated_as_empty() {
        let server = AmpServer {
            modpack_icon_url: None,
            id: "helix:test".to_owned(),
            name: "Test".to_owned(),
            instance_name: "test".to_owned(),
            kind: "minecraft",
            software: "Paper".to_owned(),
            version: "1.21.8".to_owned(),
            status: "offline".to_owned(),
            panel_running: true,
            start_on_boot: true,
            players_online: 0,
            player_count_verified: false,
            max_players: 20,
            cpu_percent: 0.0,
            memory_used_mb: 0,
            memory_limit_mb: 4096,
            tps: None,
            manager_panel_port: 0,
            panel_port: 0,
            game_port: Some(25_565),
            query_port: None,
            path: "/srv/test".to_owned(),
            warnings: Vec::new(),
            manager: "helix",
            execution_backend: "docker",
        };
        let mut active_players = 0;
        let mut active_server_count = 0;
        let mut active_servers = Vec::new();
        let mut unverified_server_count = 0;
        let mut unverified_servers = Vec::new();
        collect_active_players(
            vec![server],
            "helix_native",
            &mut active_players,
            &mut active_server_count,
            &mut active_servers,
            &mut unverified_server_count,
            &mut unverified_servers,
        );
        assert_eq!(active_players, 0);
        assert_eq!(unverified_server_count, 1);
        assert_eq!(unverified_servers[0]["reported_status"], "offline");
        let mut blockers = Vec::new();
        append_player_status_blockers(&mut blockers, active_players, unverified_server_count);
        assert_eq!(blockers[0]["code"], "player_status_unverified");
    }

    #[test]
    fn malformed_amp_inventory_items_block_reboot_and_surface_typed_health() {
        let issue = AmpInventoryIssue {
            code: "invalid_instance_panel_state",
            instance_id: Some("amp-instance".to_owned()),
            instance_name: Some("Minecraft01".to_owned()),
            message: "AMP returned incomplete or invalid Minecraft panel state.",
        };
        let health = amp_inventory_health(Some(Ok(AmpInventory {
            servers: Vec::new(),
            issue_count: 1,
            issues: vec![AmpInventoryIssue {
                code: issue.code,
                instance_id: issue.instance_id.clone(),
                instance_name: issue.instance_name.clone(),
                message: issue.message,
            }],
        })));
        assert_eq!(health["status"], "degraded");
        assert_eq!(health["unverified_instance_count"], 1);
        assert_eq!(health["issues"][0]["code"], issue.code);

        let mut unverified_server_count = 0;
        let mut unverified_servers = Vec::new();
        collect_amp_inventory_issues(
            1,
            vec![issue],
            &mut unverified_server_count,
            &mut unverified_servers,
        );
        let mut blockers = Vec::new();
        append_player_status_blockers(&mut blockers, 0, unverified_server_count);
        assert_eq!(unverified_server_count, 1);
        assert_eq!(
            unverified_servers[0]["issue_code"],
            "invalid_instance_panel_state"
        );
        assert_eq!(blockers[0]["code"], "player_status_unverified");
    }

    #[test]
    fn amp_inventory_outage_has_a_bounded_typed_error() {
        let health = amp_inventory_health(Some(Err("upstream detail".to_owned())));
        assert_eq!(health["status"], "unavailable");
        assert_eq!(health["error"]["code"], "amp_inventory_unavailable");
        assert!(!health.to_string().contains("upstream detail"));
    }
}

#[cfg(target_os = "linux")]
fn properties_port(text: &str) -> Option<u16> {
    text.lines().find_map(|line| {
        let (key, value) = line.trim().split_once('=')?;
        (key.trim() == "server-port")
            .then(|| value.trim().parse::<u16>().ok())
            .flatten()
            .filter(|port| *port >= 1_024)
    })
}
