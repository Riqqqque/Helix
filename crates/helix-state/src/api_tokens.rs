use super::{StateDatabase, StateError, apply_migration, security::append_audit};
use rusqlite::{Connection, OptionalExtension, params};

pub(super) fn migrate(connection: &mut Connection) -> Result<(), StateError> {
    apply_migration(
        connection,
        10,
        "server-api-tokens",
        r#"
CREATE TABLE server_api_tokens (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    auth_version INTEGER NOT NULL,
    verifier BLOB NOT NULL UNIQUE CHECK(length(verifier) = 32),
    name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 80),
    servers TEXT NOT NULL,
    permissions TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL CHECK(expires_at > created_at),
    revoked_at INTEGER,
    last_used_at INTEGER
) STRICT;
CREATE INDEX server_api_tokens_user ON server_api_tokens(user_id);
CREATE TABLE server_api_jobs (
    token_id TEXT NOT NULL REFERENCES server_api_tokens(id) ON DELETE CASCADE,
    job_id TEXT NOT NULL,
    server_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY(token_id,job_id)
) STRICT;
"#,
    )
}

pub struct NewApiToken {
    pub user_id: String,
    pub auth_version: i64,
    pub verifier: [u8; 32],
    pub name: String,
    pub servers: Vec<String>,
    pub permissions: Vec<String>,
    pub now: i64,
    pub expires_at: i64,
}

#[derive(Clone)]
pub struct ApiTokenRecord {
    pub id: String,
    pub user_id: String,
    pub name: String,
    pub servers: Vec<String>,
    pub permissions: Vec<String>,
    pub created_at: i64,
    pub expires_at: i64,
    pub revoked_at: Option<i64>,
    pub last_used_at: Option<i64>,
    /// False when a password or account change has invalidated the token.
    pub authorized: bool,
    /// True when an encrypted copy is stored so the owner can view the token again.
    pub viewable: bool,
}

/// Encrypted copies of token secrets live in `secret_records` under this scope.
const SECRET_SCOPE: &str = "api_token";

fn forget_token_secrets(tx: &rusqlite::Transaction<'_>, token_id: &str) -> rusqlite::Result<usize> {
    tx.execute(
        "DELETE FROM secret_records WHERE scope_type=?1 AND scope_id=?2",
        params![SECRET_SCOPE, token_id],
    )
}

fn record(row: &rusqlite::Row<'_>) -> rusqlite::Result<ApiTokenRecord> {
    Ok(ApiTokenRecord {
        id: row.get(0)?,
        user_id: row.get(1)?,
        name: row.get(2)?,
        servers: row
            .get::<_, String>(3)?
            .lines()
            .map(str::to_owned)
            .collect(),
        permissions: row
            .get::<_, String>(4)?
            .split('\n')
            .map(str::to_owned)
            .collect(),
        created_at: row.get(5)?,
        expires_at: row.get(6)?,
        revoked_at: row.get(7)?,
        last_used_at: row.get(8)?,
        authorized: row.get(9)?,
        viewable: row.get(10)?,
    })
}

const COLUMNS: &str = "t.id,t.user_id,t.name,t.servers,t.permissions,t.created_at,t.expires_at,t.revoked_at,t.last_used_at,(u.status='active' AND u.auth_version=t.auth_version),EXISTS(SELECT 1 FROM secret_records s WHERE s.scope_type='api_token' AND s.scope_id=t.id)";

/// Longest finite lifetime; `i64::MAX` marks a token that never expires.
pub const MAX_EXPIRY_DAYS: i64 = 365;

impl StateDatabase {
    pub fn api_token_jobs(&self, id: &str) -> Result<Vec<(String, String)>, StateError> {
        let connection = self.lock()?;
        let mut query = connection.prepare(
            "SELECT job_id,server_id FROM server_api_jobs WHERE token_id=?1
             ORDER BY created_at DESC,rowid DESC LIMIT 256",
        )?;
        Ok(query
            .query_map([id], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<Result<Vec<_>, _>>()?)
    }

    pub fn api_token_job_server(
        &self,
        token_id: &str,
        job_id: &str,
    ) -> Result<Option<String>, StateError> {
        Ok(self
            .lock()?
            .query_row(
                "SELECT server_id FROM server_api_jobs WHERE token_id=?1 AND job_id=?2",
                params![token_id, job_id],
                |row| row.get(0),
            )
            .optional()?)
    }

    pub fn track_api_token_job(
        &self,
        id: &str,
        job: &str,
        server: &str,
        now: i64,
    ) -> Result<(), StateError> {
        let mut connection = self.lock()?;
        let tx = connection.transaction()?;
        tx.execute(
            "INSERT OR IGNORE INTO server_api_jobs VALUES(?1,?2,?3,?4)",
            params![id, job, server, now],
        )?;
        // Unclaimed creations reserve scope slots. Unrelated activity must
        // never free one or erase the token's right to claim the result.
        tx.execute(
            "DELETE FROM server_api_jobs WHERE rowid IN (
                SELECT rowid FROM server_api_jobs WHERE token_id=?1
                ORDER BY (server_id='@create') DESC,created_at DESC,rowid DESC
                LIMIT -1 OFFSET 256
            )",
            [id],
        )?;
        tx.commit()?;
        Ok(())
    }

    /// Internal broker housekeeping only. Dispatch is serialized until the
    /// accepted job is registered, so the next request includes every claim.
    pub fn unclaimed_creation_jobs(&self) -> Result<Vec<String>, StateError> {
        let connection = self.lock()?;
        let mut query =
            connection.prepare("SELECT job_id FROM server_api_jobs WHERE server_id='@create'")?;
        Ok(query
            .query_map([], |row| row.get(0))?
            .collect::<Result<Vec<_>, _>>()?)
    }

    /// Count in-flight creations in the same snapshot as the active scopes.
    pub fn api_token_creation_available(&self, id: &str, now: i64) -> Result<bool, StateError> {
        let connection = self.lock()?;
        let sql = format!(
            "SELECT {COLUMNS},
            (SELECT count(*) FROM server_api_jobs j WHERE j.token_id=t.id AND j.server_id='@create')
            FROM server_api_tokens t JOIN users u ON u.id=t.user_id
            WHERE t.id=?1 AND t.revoked_at IS NULL AND t.expires_at>?2"
        );
        Ok(connection
            .query_row(&sql, params![id, now], |row| {
                let token = record(row)?;
                Ok(token.authorized
                    && token.permissions.iter().any(|p| p == "create")
                    && usize::try_from(row.get::<_, i64>(11)?)
                        .is_ok_and(|count| count < 64usize.saturating_sub(token.servers.len())))
            })
            .optional()?
            .unwrap_or(false))
    }

    pub fn mark_api_token_creation_failed(&self, id: &str, job_id: &str) -> Result<(), StateError> {
        self.lock()?.execute(
            "UPDATE server_api_jobs SET server_id='@failed' WHERE token_id=?1 AND job_id=?2 AND server_id='@create'",
            params![id,job_id])?;
        Ok(())
    }

    /// Commit a successful broker result only once, against the exact creation
    /// job registered for this token. No request-supplied server ID is accepted.
    pub fn attach_created_server(
        &self,
        token_id: &str,
        job_id: &str,
        server_id: &str,
        now: i64,
    ) -> Result<bool, StateError> {
        if !server_id
            .strip_prefix("helix:")
            .is_some_and(|id| uuid::Uuid::parse_str(id).is_ok_and(|v| v.to_string() == id))
        {
            return Ok(false);
        }
        let mut connection = self.lock()?;
        let tx = connection.transaction()?;
        let Some(token)=tx.query_row(
            &format!("SELECT {COLUMNS} FROM server_api_tokens t JOIN users u ON u.id=t.user_id
               WHERE t.id=?1 AND t.revoked_at IS NULL AND t.expires_at>?2
                 AND EXISTS(SELECT 1 FROM server_api_jobs j WHERE j.token_id=t.id AND j.job_id=?3 AND j.server_id='@create')"),
            params![token_id,now,job_id],record).optional()? else { return Ok(false) };
        if !token.authorized
            || !token.permissions.iter().any(|p| p == "create")
            || token.servers.len() >= 64
        {
            return Ok(false);
        }
        let mut servers = token.servers;
        servers.push(server_id.to_owned());
        servers.sort();
        servers.dedup();
        tx.execute(
            "UPDATE server_api_tokens SET servers=?1 WHERE id=?2",
            params![servers.join("\n"), token_id],
        )?;
        tx.execute(
            "UPDATE server_api_jobs SET server_id=?1 WHERE token_id=?2 AND job_id=?3",
            params![server_id, token_id, job_id],
        )?;
        super::security::append_audit_detail(
            &tx,
            now,
            Some(&token.user_id),
            "api_token.server_created",
            (
                Some("server"),
                Some(server_id),
                "success",
                &serde_json::json!({"token_id":token_id,"job_id":job_id}).to_string(),
            ),
        )?;
        tx.commit()?;
        Ok(true)
    }

    pub fn create_api_token(&self, input: NewApiToken) -> Result<String, StateError> {
        let valid_values = |values: &[String]| {
            !values.is_empty()
                && values.len() <= 64
                && values.iter().all(|s| {
                    !s.is_empty()
                        && s.len() <= 128
                        && s.bytes()
                            .all(|b| b.is_ascii_alphanumeric() || b"-_.:".contains(&b))
                })
        };
        if input.name.trim().is_empty()
            || input.name.len() > 80
            || input.name.chars().any(char::is_control)
            || !(valid_values(&input.servers)
                || (input.servers.is_empty() && input.permissions.iter().any(|p| p == "create")))
            || !valid_values(&input.permissions)
            || input.now < 0
            || input.expires_at <= input.now
            || (input.expires_at != i64::MAX
                && input.expires_at.saturating_sub(input.now) > MAX_EXPIRY_DAYS * 86_400_000)
        {
            return Err(StateError::InvalidSecurityInput(
                "invalid API token scope or expiration",
            ));
        }
        let mut connection = self.lock()?;
        let tx = connection.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        let current: bool = tx.query_row("SELECT EXISTS(SELECT 1 FROM users WHERE id=?1 AND auth_version=?2 AND status='active')", params![input.user_id,input.auth_version], |r| r.get(0))?;
        tx.execute(
            "DELETE FROM secret_records WHERE scope_type=?1 AND scope_id IN
             (SELECT id FROM server_api_tokens WHERE revoked_at IS NOT NULL OR expires_at<=?2)",
            params![SECRET_SCOPE, input.now],
        )?;
        tx.execute(
            "DELETE FROM server_api_tokens WHERE revoked_at IS NOT NULL OR expires_at<=?1",
            [input.now],
        )?;
        let count: i64 =
            tx.query_row("SELECT COUNT(*) FROM server_api_tokens", [], |r| r.get(0))?;
        if !current || count >= 256 {
            return Err(StateError::InvalidSecurityInput(
                "account changed or API token limit reached",
            ));
        }
        let id = super::random_uuid_v4()?.to_string();
        tx.execute("INSERT INTO server_api_tokens(id,user_id,auth_version,verifier,name,servers,permissions,created_at,expires_at) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9)",
            params![id,input.user_id,input.auth_version,input.verifier.as_slice(),input.name,input.servers.join("\n"),input.permissions.join("\n"),input.now,input.expires_at])?;
        append_audit(
            &tx,
            input.now,
            Some(&input.user_id),
            "api_token.created",
            Some("api_token"),
            Some(&id),
            "success",
        )?;
        tx.commit()?;
        Ok(id)
    }

    pub fn list_api_tokens(&self, user_id: &str) -> Result<Vec<ApiTokenRecord>, StateError> {
        let connection = self.lock()?;
        let mut query = connection.prepare(&format!("SELECT {COLUMNS} FROM server_api_tokens t JOIN users u ON u.id=t.user_id WHERE t.user_id=?1 ORDER BY t.created_at DESC LIMIT 256"))?;
        Ok(query
            .query_map([user_id], record)?
            .collect::<Result<Vec<_>, _>>()?)
    }

    pub fn active_owned_api_token(
        &self,
        user_id: &str,
        id: &str,
        now: i64,
    ) -> Result<Option<ApiTokenRecord>, StateError> {
        Ok(self
            .lock()?
            .query_row(
                &format!(
                    "SELECT {COLUMNS} FROM server_api_tokens t JOIN users u ON u.id=t.user_id
                WHERE t.id=?1 AND t.user_id=?2 AND t.revoked_at IS NULL AND t.expires_at>?3
                  AND u.status='active' AND u.auth_version=t.auth_version"
                ),
                params![id, user_id, now],
                record,
            )
            .optional()?)
    }

    /// Recheck a credential after waiting. Rotation preserves the token ID.
    pub fn api_token_is_current(
        &self,
        id: &str,
        verifier: &[u8; 32],
        now: i64,
    ) -> Result<bool, StateError> {
        Ok(self.lock()?.query_row(
            "SELECT EXISTS(SELECT 1 FROM server_api_tokens t JOIN users u ON u.id=t.user_id
                WHERE t.id=?1 AND t.verifier=?2 AND t.revoked_at IS NULL AND t.expires_at>?3
                  AND u.status='active' AND u.auth_version=t.auth_version)",
            params![id, verifier.as_slice(), now],
            |row| row.get(0),
        )?)
    }

    pub fn revoke_api_token(&self, user_id: &str, id: &str, now: i64) -> Result<bool, StateError> {
        let mut connection = self.lock()?;
        let tx = connection.transaction()?;
        let changed = tx.execute("UPDATE server_api_tokens SET revoked_at=COALESCE(revoked_at,?3) WHERE user_id=?1 AND id=?2",params![user_id,id,now])? > 0;
        if changed {
            forget_token_secrets(&tx, id)?;
            append_audit(
                &tx,
                now,
                Some(user_id),
                "api_token.revoked",
                Some("api_token"),
                Some(id),
                "success",
            )?;
        }
        tx.commit()?;
        Ok(changed)
    }

    pub fn rotate_api_token(
        &self,
        user_id: &str,
        id: &str,
        verifier: &[u8; 32],
        now: i64,
    ) -> Result<bool, StateError> {
        let mut connection = self.lock()?;
        let tx = connection.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        let changed = tx.execute(
            "UPDATE server_api_tokens SET verifier=?4, last_used_at=NULL
             WHERE id=?1 AND user_id=?2 AND revoked_at IS NULL AND expires_at>?3
             AND EXISTS(SELECT 1 FROM users u WHERE u.id=?2 AND u.status='active'
                        AND u.auth_version=server_api_tokens.auth_version)",
            params![id, user_id, now, verifier.as_slice()],
        )? > 0;
        if changed {
            // The old secret no longer works; the caller stores the new one.
            forget_token_secrets(&tx, id)?;
            append_audit(
                &tx,
                now,
                Some(user_id),
                "api_token.rotated",
                Some("api_token"),
                Some(id),
                "success",
            )?;
        }
        tx.commit()?;
        Ok(changed)
    }

    /// Newest encrypted copy of a token's secret, if one was stored.
    pub fn api_token_secret_id(&self, token_id: &str) -> Result<Option<String>, StateError> {
        let connection = self.lock()?;
        Ok(connection
            .query_row(
                "SELECT id FROM secret_records WHERE scope_type=?1 AND scope_id=?2
                 ORDER BY created_at_unix_ms DESC LIMIT 1",
                params![SECRET_SCOPE, token_id],
                |row| row.get(0),
            )
            .optional()?)
    }

    pub fn audit_api_token_revealed(
        &self,
        user_id: &str,
        token_id: &str,
        now: i64,
    ) -> Result<(), StateError> {
        let mut connection = self.lock()?;
        let tx = connection.transaction()?;
        append_audit(
            &tx,
            now,
            Some(user_id),
            "api_token.revealed",
            Some("api_token"),
            Some(token_id),
            "success",
        )?;
        tx.commit()?;
        Ok(())
    }

    pub fn authenticate_api_token(
        &self,
        verifier: &[u8; 32],
        now: i64,
    ) -> Result<Option<ApiTokenRecord>, StateError> {
        let connection = self.lock()?;
        Ok(connection.query_row(&format!("SELECT {COLUMNS} FROM server_api_tokens t JOIN users u ON u.id=t.user_id WHERE verifier=?1 AND revoked_at IS NULL AND expires_at>?2 AND u.status='active' AND u.auth_version=t.auth_version"),params![verifier.as_slice(),now],record).optional()?)
    }

    pub fn audit_api_token(
        &self,
        token: &ApiTokenRecord,
        permission: &str,
        server: &str,
        outcome: &str,
        now: i64,
    ) -> Result<(), StateError> {
        let mut connection = self.lock()?;
        let tx = connection.transaction()?;
        tx.execute("UPDATE server_api_tokens SET last_used_at=?2 WHERE id=?1 AND (last_used_at IS NULL OR last_used_at < ?2-60000)",params![token.id,now])?;
        let detail: String =
            tx.query_row("SELECT json_object('token_id',?1)", [&token.id], |r| {
                r.get(0)
            })?;
        super::security::append_audit_detail(
            &tx,
            now,
            Some(&token.user_id),
            &format!("api_token.{permission}"),
            (Some("server"), Some(server), outcome, &detail),
        )?;
        tx.commit()?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const OWNER: &str = "15cf6706-40bb-4e30-a779-d08b67c8c9d6";

    fn create_token(state: &StateDatabase) -> String {
        state.lock().unwrap().execute(
            "INSERT INTO users(id, login_name, display_name, password_phc, password_policy_version,
                               status, created_at_unix_ms, updated_at_unix_ms)
             VALUES(?1, 'owner', 'Owner', '$argon2id$unused-test-fixture', 1, 'active', 1, 1)",
            [OWNER],
        ).unwrap();
        state
            .create_api_token(NewApiToken {
                user_id: OWNER.into(),
                auth_version: 1,
                verifier: [7; 32],
                name: "test".into(),
                servers: vec![],
                permissions: vec!["create".into()],
                now: 1,
                expires_at: 100,
            })
            .unwrap()
    }

    #[test]
    fn waits_and_reveals_require_a_current_credential() {
        let temp = crate::private_test_directory("token lifecycle");
        let db = crate::DatabaseSet::open_for_daemon(temp.path()).unwrap();
        let state = db.state();
        let id = create_token(state);
        let current = |byte, now| state.api_token_is_current(&id, &[byte; 32], now).unwrap();
        let visible = |owner, now| {
            state
                .active_owned_api_token(owner, &id, now)
                .unwrap()
                .is_some()
        };
        assert!(current(7, 99) && visible(OWNER, 99));
        assert!(!visible("other", 99));
        assert!(!current(7, 100) && !visible(OWNER, 100));
        assert!(state.rotate_api_token(OWNER, &id, &[8; 32], 2).unwrap());
        assert!(!current(7, 3) && current(8, 3));
        state
            .lock()
            .unwrap()
            .execute("UPDATE users SET auth_version=auth_version+1", [])
            .unwrap();
        assert!(!current(8, 4) && !visible(OWNER, 4));
    }

    #[test]
    fn pending_creations_survive_job_churn_and_same_tick_retention() {
        let temp = crate::private_test_directory("job retention");
        let db = crate::DatabaseSet::open_for_daemon(temp.path()).unwrap();
        let state = db.state();
        let id = create_token(state);
        state
            .track_api_token_job(&id, "creating", "@create", 1)
            .unwrap();
        state
            .lock()
            .unwrap()
            .execute(
                "WITH RECURSIVE jobs(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM jobs WHERE n<255)
             INSERT INTO server_api_jobs SELECT ?1,'job-'||n,'helix:one',2 FROM jobs",
                [&id],
            )
            .unwrap();
        state
            .track_api_token_job(&id, "newest", "helix:two", 2)
            .unwrap();
        let jobs = state.api_token_jobs(&id).unwrap();
        assert_eq!(jobs.len(), 256);
        assert_eq!(state.unclaimed_creation_jobs().unwrap(), ["creating"]);
        assert_eq!(jobs[0].0, "newest");
        assert_eq!(state.api_token_job_server("other", "newest").unwrap(), None);
        assert_eq!(state.api_token_job_server(&id, "job-1").unwrap(), None);
        assert_eq!(
            state
                .api_token_job_server(&id, "creating")
                .unwrap()
                .as_deref(),
            Some("@create")
        );
        assert!(
            state
                .attach_created_server(&id, "creating", &format!("helix:{OWNER}"), 3)
                .unwrap()
        );
    }
}
