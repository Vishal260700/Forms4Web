import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { installAttachmentQuota } from "./attachment-quota.js";
import { plans } from "./config.js";

export const detachedGoogleSheetsTabsSchema = `
  CREATE TABLE IF NOT EXISTS google_sheets_detached_tabs (
    form_id TEXT NOT NULL REFERENCES forms(id) ON DELETE CASCADE,
    spreadsheet_id TEXT NOT NULL, sheet_id INTEGER NOT NULL,
    next_row INTEGER NOT NULL, column_layout TEXT NOT NULL,
    PRIMARY KEY (form_id, spreadsheet_id, sheet_id)
  );
  CREATE INDEX IF NOT EXISTS google_sheets_detached_tabs_destination
    ON google_sheets_detached_tabs(spreadsheet_id, sheet_id, form_id);
`;

export const telegramConnectionSchema = `
  CREATE TABLE IF NOT EXISTS telegram_connection_proofs (
    form_id TEXT NOT NULL REFERENCES forms(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    proof_id TEXT NOT NULL UNIQUE, token_digest TEXT NOT NULL UNIQUE,
    bot_username TEXT NOT NULL, expires_at INTEGER NOT NULL, chat TEXT,
    PRIMARY KEY (form_id, user_id)
  );
  CREATE INDEX IF NOT EXISTS telegram_connection_expiry ON telegram_connection_proofs(expires_at);
`;

export const archivedFormActivitySchema = `
  CREATE TABLE IF NOT EXISTS archived_form_activity_daily (
    workspace TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    event_day TEXT NOT NULL, submissions INTEGER NOT NULL, spam INTEGER NOT NULL,
    PRIMARY KEY (workspace, event_day)
  );
  CREATE INDEX IF NOT EXISTS archived_form_activity_daily_expiry ON archived_form_activity_daily(event_day);
`;

export const workspaceActivityMinuteSchema = `
  CREATE TABLE IF NOT EXISTS workspace_activity_minutes (
    workspace TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    event_minute TEXT NOT NULL, submissions INTEGER NOT NULL, spam INTEGER NOT NULL,
    PRIMARY KEY (workspace, event_minute)
  );
  CREATE INDEX IF NOT EXISTS workspace_activity_minutes_expiry ON workspace_activity_minutes(event_minute);
`;

export const smtpUsageSchema = `
  CREATE TABLE IF NOT EXISTS smtp_monthly_usage (
    period TEXT NOT NULL,
    category TEXT NOT NULL CHECK (category IN ('notification', 'transactional')),
    recipients INTEGER NOT NULL CHECK (recipients >= 0),
    attachment_bytes INTEGER NOT NULL CHECK (attachment_bytes >= 0),
    PRIMARY KEY (period, category)
  );
`;

export const submissionApiThrottleSchema = `
  CREATE TABLE IF NOT EXISTS submission_api_throttle (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    next_admission_ms INTEGER NOT NULL
  );
`;

export const demoSubmissionsSchema = `
  CREATE TABLE IF NOT EXISTS demo_submissions (
    session_digest TEXT PRIMARY KEY, payload TEXT NOT NULL, expires_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS demo_submissions_expiry ON demo_submissions(expires_at);
`;

export const workspaceIdentitySchema = `
  CREATE TABLE IF NOT EXISTS user_onboarding (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    personal_workspace TEXT NOT NULL, step TEXT NOT NULL DEFAULT 'welcome',
    draft TEXT NOT NULL DEFAULT '{}', revision INTEGER NOT NULL DEFAULT 0, completed_at TEXT
  );
  CREATE TABLE IF NOT EXISTS cognito_accounts (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    pool_id TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS workspace_invitation_links (
    invitation_id TEXT PRIMARY KEY REFERENCES invitations(id) ON DELETE CASCADE,
    token TEXT NOT NULL UNIQUE, job_id TEXT REFERENCES dispatch_jobs(id) ON DELETE SET NULL
  );
  CREATE TABLE IF NOT EXISTS accepted_workspace_invitation_links (
    token TEXT PRIMARY KEY, workspace TEXT NOT NULL, user_id TEXT NOT NULL, expires_at INTEGER NOT NULL,
    FOREIGN KEY (workspace, user_id) REFERENCES memberships(workspace, user_id) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS accepted_workspace_invitation_links_expiry
    ON accepted_workspace_invitation_links(expires_at);
`;

export const formCreationReceiptSchema = `
  CREATE TABLE IF NOT EXISTS form_creation_receipts (
    workspace TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    request_id TEXT NOT NULL, request_digest TEXT NOT NULL, form_id TEXT NOT NULL, expires_at INTEGER NOT NULL,
    PRIMARY KEY (workspace, user_id, request_id)
  );
  CREATE INDEX IF NOT EXISTS form_creation_receipts_expiry ON form_creation_receipts(expires_at);
`;

export const spamFolderViewSchema = `
  CREATE TABLE IF NOT EXISTS spam_folder_views (
    form_id TEXT NOT NULL REFERENCES forms(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    viewed_through TEXT NOT NULL,
    PRIMARY KEY (form_id, user_id)
  );
  CREATE INDEX IF NOT EXISTS spam_folder_views_user ON spam_folder_views(user_id);
`;

export const applicationSchema = `
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS google_identities (
    subject TEXT PRIMARY KEY, user_id TEXT UNIQUE NOT NULL REFERENCES users(id) ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS google_sign_in_flows (
    state_digest TEXT PRIMARY KEY, browser_digest TEXT UNIQUE NOT NULL,
    verifier TEXT NOT NULL, nonce TEXT NOT NULL, return_path TEXT NOT NULL, expires_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS google_sign_in_flows_expiry ON google_sign_in_flows(expires_at);
  CREATE TABLE IF NOT EXISTS user_profiles (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    display_name TEXT NOT NULL DEFAULT ''
  );
  CREATE TABLE IF NOT EXISTS user_preferences (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    timezone TEXT NOT NULL DEFAULT '', monthly_email INTEGER NOT NULL DEFAULT 0,
    monthly_email_since TEXT
  );
  CREATE TABLE IF NOT EXISTS user_photos (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    type TEXT NOT NULL, image TEXT NOT NULL, changed_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS account_email_changes (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    session_digest TEXT NOT NULL REFERENCES sessions(digest) ON DELETE CASCADE,
    email TEXT NOT NULL, current_digest TEXT NOT NULL, next_digest TEXT NOT NULL,
    expires_at INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS account_passwords (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    salt TEXT NOT NULL, digest TEXT NOT NULL, changed_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS account_security_codes (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    session_digest TEXT NOT NULL REFERENCES sessions(digest) ON DELETE CASCADE,
    purpose TEXT NOT NULL CHECK (purpose IN ('password', 'delete')),
    digest TEXT NOT NULL, expires_at INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, purpose)
  );
  CREATE TABLE IF NOT EXISTS account_deletions (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    purge_after INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS account_deletions_due ON account_deletions(purge_after);
  CREATE TABLE IF NOT EXISTS usage_notifications (
    scope TEXT NOT NULL, period TEXT NOT NULL, kind TEXT NOT NULL,
    PRIMARY KEY (scope, period, kind)
  );
  CREATE TABLE IF NOT EXISTS workspaces (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, plan TEXT NOT NULL DEFAULT 'free',
    stripe_customer TEXT UNIQUE, stripe_subscription TEXT UNIQUE,
    checkout_key TEXT, checkout_until INTEGER, checkout_price TEXT, checkout_session TEXT,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS memberships (
    workspace TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK (role IN ('owner', 'member')),
    active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
    PRIMARY KEY (workspace, user_id)
  );
  CREATE TABLE IF NOT EXISTS invitations (
    id TEXT PRIMARY KEY, workspace TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    email TEXT NOT NULL, expires_at INTEGER NOT NULL, UNIQUE (workspace, email)
  );
  CREATE TABLE IF NOT EXISTS form_editor_grants (
    workspace TEXT NOT NULL, user_id TEXT NOT NULL, PRIMARY KEY (workspace, user_id),
    FOREIGN KEY (workspace, user_id) REFERENCES memberships(workspace, user_id) ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS form_editor_invitations (
    invitation_id TEXT PRIMARY KEY REFERENCES invitations(id) ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS notification_addresses (
    workspace TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    email TEXT NOT NULL, verified_at TEXT, verification_digest TEXT, expires_at INTEGER,
    attempts INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (workspace, email)
  );
  CREATE INDEX IF NOT EXISTS notification_addresses_expiry ON notification_addresses(expires_at) WHERE verified_at IS NULL;
  CREATE TABLE IF NOT EXISTS sessions (
    digest TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    workspace TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, expires_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS codes (
    email TEXT PRIMARY KEY, digest TEXT NOT NULL, expires_at INTEGER NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS rate_limits (
    bucket TEXT NOT NULL, starts_at INTEGER NOT NULL, count INTEGER NOT NULL,
    PRIMARY KEY (bucket, starts_at)
  );
  ${submissionApiThrottleSchema}
  ${demoSubmissionsSchema}
  CREATE TABLE IF NOT EXISTS forms (
    id TEXT PRIMARY KEY, workspace TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    access_key TEXT UNIQUE NOT NULL, name TEXT NOT NULL, recipient_email TEXT NOT NULL,
    settings TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL, starred INTEGER NOT NULL DEFAULT 0, sort_order INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS submissions (
    id TEXT PRIMARY KEY, form_id TEXT NOT NULL REFERENCES forms(id) ON DELETE CASCADE,
    fields TEXT NOT NULL, created_at TEXT NOT NULL, expires_at TEXT,
    delivery_status TEXT NOT NULL DEFAULT 'queued', spam_at TEXT, spam_reason TEXT, attribution TEXT
  );
  CREATE TABLE IF NOT EXISTS attachments (
    id TEXT PRIMARY KEY, submission_id TEXT NOT NULL REFERENCES submissions(id) ON DELETE CASCADE,
    workspace TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    file_name TEXT NOT NULL, content_type TEXT NOT NULL, size INTEGER NOT NULL,
    content TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS usage (
    workspace TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    period TEXT NOT NULL, count INTEGER NOT NULL, PRIMARY KEY (workspace, period)
  );
  CREATE TABLE IF NOT EXISTS spam_usage (
    workspace TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    period TEXT NOT NULL, count INTEGER NOT NULL, PRIMARY KEY (workspace, period)
  );
  CREATE TABLE IF NOT EXISTS workspace_activity_totals (
    workspace TEXT PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
    submissions INTEGER NOT NULL DEFAULT 0, spam INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS support_requests (
    id TEXT PRIMARY KEY, kind TEXT NOT NULL, details TEXT NOT NULL, created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS support_abuse_reports ON support_requests(created_at DESC, id DESC) WHERE kind = 'abuse';
  CREATE TABLE IF NOT EXISTS abuse_report_reviews (
    report_id TEXT PRIMARY KEY REFERENCES support_requests(id) ON DELETE CASCADE,
    status TEXT NOT NULL CHECK (status IN ('pending', 'in_review', 'resolved', 'dismissed')),
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS feedback_board_candidates (
    request_id TEXT PRIMARY KEY REFERENCES support_requests(id) ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS feedback_ideas (
    id TEXT PRIMARY KEY, source_request TEXT UNIQUE REFERENCES support_requests(id) ON DELETE SET NULL,
    title TEXT NOT NULL, summary TEXT NOT NULL, status TEXT NOT NULL CHECK (status IN ('open', 'planned', 'in_progress', 'shipped')),
    published_at TEXT NOT NULL, hidden_at TEXT
  );
  CREATE TABLE IF NOT EXISTS feedback_idea_votes (
    idea_id TEXT NOT NULL REFERENCES feedback_ideas(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    PRIMARY KEY (idea_id, user_id)
  );
  CREATE INDEX IF NOT EXISTS feedback_ideas_public ON feedback_ideas(published_at DESC, id DESC) WHERE hidden_at IS NULL;
  CREATE INDEX IF NOT EXISTS feedback_votes_user ON feedback_idea_votes(user_id);
  CREATE TABLE IF NOT EXISTS dispatch_jobs (
    id TEXT PRIMARY KEY, kind TEXT NOT NULL, payload TEXT NOT NULL,
    submission_id TEXT REFERENCES submissions(id) ON DELETE CASCADE,
    support_id TEXT REFERENCES support_requests(id) ON DELETE CASCADE,
    available_at INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
    expires_at INTEGER NOT NULL, finished_at INTEGER, status TEXT NOT NULL DEFAULT 'queued'
  );
  CREATE TABLE IF NOT EXISTS billing_events (
    id TEXT PRIMARY KEY, received_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS billing_addon_requests (
    workspace TEXT PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
    request_id TEXT NOT NULL, expires_at INTEGER NOT NULL, in_flight_until INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS ended_billing_subscriptions (
    id TEXT PRIMARY KEY, ended_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS workspace_white_label (
    workspace TEXT PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
    price TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS workspace_capacity_addons (
    workspace TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    sku TEXT NOT NULL CHECK (sku IN ('seats', 'linkedAddresses', 'storage')),
    price TEXT NOT NULL,
    quantity INTEGER NOT NULL CHECK (quantity > 0),
    PRIMARY KEY (workspace, sku)
  );
  CREATE TABLE IF NOT EXISTS read_api_keys (
    id TEXT PRIMARY KEY, workspace TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    form_id TEXT REFERENCES forms(id) ON DELETE CASCADE, name TEXT NOT NULL,
    secret_digest TEXT UNIQUE NOT NULL, prefix TEXT NOT NULL, scopes TEXT NOT NULL,
    created_at TEXT NOT NULL, last_used_at TEXT, revoked_at TEXT
  );
  CREATE TABLE IF NOT EXISTS health_samples (
    checked_at TEXT PRIMARY KEY, status TEXT NOT NULL, services TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS google_sheets_connections (
    id TEXT PRIMARY KEY, form_id TEXT NOT NULL UNIQUE REFERENCES forms(id) ON DELETE CASCADE,
    spreadsheet_id TEXT NOT NULL, credentials TEXT NOT NULL, created_at TEXT NOT NULL,
    next_row INTEGER NOT NULL, grid_rows INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'active', last_delivered_at TEXT,
    sheet_id INTEGER NOT NULL DEFAULT 0, sheet_title TEXT NOT NULL DEFAULT 'Submissions'
  );
  CREATE TABLE IF NOT EXISTS google_sheets_oauth_states (
    state_digest TEXT PRIMARY KEY, form_id TEXT NOT NULL UNIQUE REFERENCES forms(id) ON DELETE CASCADE,
    session_digest TEXT NOT NULL REFERENCES sessions(digest) ON DELETE CASCADE,
    verifier TEXT NOT NULL, expires_at INTEGER NOT NULL, claimed INTEGER NOT NULL DEFAULT 0
  );
  ${detachedGoogleSheetsTabsSchema}
  CREATE TABLE IF NOT EXISTS form_webhook_destinations (
    sequence INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE,
    form_id TEXT NOT NULL REFERENCES forms(id) ON DELETE CASCADE,
    name TEXT NOT NULL, destination TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS form_webhook_destinations_form ON form_webhook_destinations(form_id, sequence);
  ${telegramConnectionSchema}
  CREATE INDEX IF NOT EXISTS memberships_user ON memberships(user_id);
  CREATE INDEX IF NOT EXISTS invitations_email ON invitations(email, expires_at);
  CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions(expires_at);
  CREATE INDEX IF NOT EXISTS forms_workspace ON forms(workspace, created_at);
  CREATE INDEX IF NOT EXISTS submissions_form ON submissions(form_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS attachments_submission ON attachments(submission_id);
  CREATE INDEX IF NOT EXISTS dispatch_ready ON dispatch_jobs(status, finished_at, available_at);
  CREATE INDEX IF NOT EXISTS dispatch_submission ON dispatch_jobs(submission_id);
  CREATE INDEX IF NOT EXISTS read_api_keys_workspace ON read_api_keys(workspace);
  CREATE INDEX IF NOT EXISTS google_sheets_oauth_expiry ON google_sheets_oauth_states(expires_at);
`;

export const pipelineSchema = `
  CREATE TABLE IF NOT EXISTS submission_receipts (
    form_id TEXT NOT NULL REFERENCES forms(id) ON DELETE CASCADE,
    key_digest TEXT NOT NULL, request_digest TEXT NOT NULL,
    submission_id TEXT REFERENCES submissions(id) ON DELETE SET NULL,
    claim_token TEXT, expires_at INTEGER NOT NULL,
    PRIMARY KEY (form_id, key_digest)
  );
  CREATE INDEX IF NOT EXISTS submission_receipts_expiry ON submission_receipts(expires_at);
  CREATE INDEX IF NOT EXISTS submission_receipts_submission ON submission_receipts(submission_id);
  CREATE INDEX IF NOT EXISTS dispatch_expiry ON dispatch_jobs(expires_at) WHERE finished_at IS NULL;
  CREATE INDEX IF NOT EXISTS dispatch_finished ON dispatch_jobs(finished_at) WHERE finished_at IS NOT NULL;
  CREATE INDEX IF NOT EXISTS dispatch_lane_ready ON dispatch_jobs(
    (CASE kind WHEN 'google-sheets' THEN 'sheets' WHEN 'webhook' THEN 'webhook' ELSE 'email' END), available_at
  ) WHERE finished_at IS NULL;
  CREATE TABLE IF NOT EXISTS worker_progress (
    role TEXT PRIMARY KEY, last_started_at INTEGER NOT NULL, last_succeeded_at INTEGER, last_failed_at INTEGER
  );
  CREATE TABLE IF NOT EXISTS billing_reconciliation_leases (
    subscription_id TEXT PRIMARY KEY, token TEXT NOT NULL, held_until INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS billing_reconciliation_expiry ON billing_reconciliation_leases(held_until);
  CREATE TABLE IF NOT EXISTS analytics_events (
    id TEXT PRIMARY KEY, form_id TEXT NOT NULL REFERENCES forms(id) ON DELETE CASCADE,
    event_day TEXT NOT NULL, accepted INTEGER NOT NULL CHECK (accepted IN (0, 1)),
    queued_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS analytics_events_queue ON analytics_events(queued_at, id);
  CREATE INDEX IF NOT EXISTS analytics_events_form ON analytics_events(form_id, event_day);
  CREATE INDEX IF NOT EXISTS analytics_events_expiry ON analytics_events(event_day);
  CREATE TABLE IF NOT EXISTS form_activity_daily (
    form_id TEXT NOT NULL REFERENCES forms(id) ON DELETE CASCADE, event_day TEXT NOT NULL,
    submissions INTEGER NOT NULL, spam INTEGER NOT NULL,
    PRIMARY KEY (form_id, event_day)
  );
  CREATE INDEX IF NOT EXISTS form_activity_daily_expiry ON form_activity_daily(event_day);
  CREATE INDEX IF NOT EXISTS codes_expiry ON codes(expires_at);
  CREATE INDEX IF NOT EXISTS account_email_changes_expiry ON account_email_changes(expires_at);
  CREATE INDEX IF NOT EXISTS account_security_codes_expiry ON account_security_codes(expires_at);
  CREATE INDEX IF NOT EXISTS invitations_expiry ON invitations(expires_at);
  CREATE INDEX IF NOT EXISTS rate_limits_expiry ON rate_limits(starts_at);
  CREATE INDEX IF NOT EXISTS billing_events_expiry ON billing_events(received_at);
  CREATE INDEX IF NOT EXISTS support_requests_expiry ON support_requests(created_at);
  CREATE INDEX IF NOT EXISTS usage_period ON usage(period);
  CREATE INDEX IF NOT EXISTS spam_usage_period ON spam_usage(period);
  CREATE INDEX IF NOT EXISTS usage_notifications_period ON usage_notifications(period);
`;

export function storedPayloads(encryptionKey) {
  const key = encryptionKey ? Buffer.from(encryptionKey, "base64") : null;
  if (key && key.length !== 32) throw new Error("DATA_ENCRYPTION_KEY must decode to 32 bytes.");

  function pack(value) {
    const data = JSON.stringify(value);
    if (!key) return data;
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, nonce);
    const body = Buffer.concat([cipher.update(data, "utf8"), cipher.final()]);
    return "v1:" + Buffer.concat([nonce, cipher.getAuthTag(), body]).toString("base64");
  }

  function unpack(value) {
    if (!value.startsWith("v1:")) return JSON.parse(value);
    if (!key) throw new Error("DATA_ENCRYPTION_KEY is required to read stored data.");
    const raw = Buffer.from(value.slice(3), "base64");
    const decipher = createDecipheriv("aes-256-gcm", key, raw.subarray(0, 12));
    decipher.setAuthTag(raw.subarray(12, 28));
    return JSON.parse(Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]));
  }

  return { pack, unpack };
}

export function openStore(path, encryptionKey) {
  const payloads = storedPayloads(encryptionKey);
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path);
  db.exec("PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
  db.exec(applicationSchema);
  db.exec(smtpUsageSchema);
  db.exec(workspaceIdentitySchema);
  db.exec(formCreationReceiptSchema);
  db.exec(spamFolderViewSchema);
  const schemaVersion = db.prepare("PRAGMA user_version").get().user_version;
  if (schemaVersion < 2) {
    db.exec("BEGIN IMMEDIATE");
    try {
      if (!db.prepare("PRAGMA table_info(submissions)").all().some(column => column.name === "expires_at")) {
        db.exec("ALTER TABLE submissions ADD COLUMN expires_at TEXT");
      }
      for (const [plan, limits] of Object.entries(plans)) {
        db.prepare(`
          UPDATE submissions SET expires_at = strftime('%Y-%m-%dT%H:%M:%fZ', created_at, ?)
          WHERE expires_at IS NULL AND form_id IN (
            SELECT forms.id FROM forms JOIN workspaces ON workspaces.id = forms.workspace WHERE plan = ?
          )
        `).run("+" + limits.retentionDays + " days", plan);
      }
      db.exec("CREATE INDEX IF NOT EXISTS submissions_expiry ON submissions(expires_at); PRAGMA user_version = 2; COMMIT;");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  if (schemaVersion < 3) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const columns = new Set(db.prepare("PRAGMA table_info(forms)").all().map(column => column.name));
      if (!columns.has("starred")) db.exec("ALTER TABLE forms ADD COLUMN starred INTEGER NOT NULL DEFAULT 0");
      if (!columns.has("sort_order")) db.exec("ALTER TABLE forms ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0");
      db.exec(`
        CREATE INDEX IF NOT EXISTS forms_library_order ON forms(workspace, sort_order, created_at DESC, id DESC);
        PRAGMA user_version = 3; COMMIT;
      `);
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  if (schemaVersion < 4) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const columns = new Set(db.prepare("PRAGMA table_info(submissions)").all().map(column => column.name));
      if (!columns.has("spam_at")) db.exec("ALTER TABLE submissions ADD COLUMN spam_at TEXT");
      if (!columns.has("spam_reason")) db.exec("ALTER TABLE submissions ADD COLUMN spam_reason TEXT");
      db.exec(`CREATE INDEX IF NOT EXISTS submissions_spam
        ON submissions(form_id, spam_at DESC) WHERE spam_at IS NOT NULL;
        PRAGMA user_version = 4; COMMIT;`);
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  if (schemaVersion < 5) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const columns = new Set(db.prepare("PRAGMA table_info(google_sheets_connections)").all().map(column => column.name));
      if (!columns.has("sheet_id")) db.exec("ALTER TABLE google_sheets_connections ADD COLUMN sheet_id INTEGER NOT NULL DEFAULT 0");
      if (!columns.has("sheet_title")) db.exec("ALTER TABLE google_sheets_connections ADD COLUMN sheet_title TEXT NOT NULL DEFAULT 'Submissions'");
      db.exec("PRAGMA user_version = 5; COMMIT;");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  if (schemaVersion < 6) {
    db.exec("BEGIN IMMEDIATE");
    try {
      if (!db.prepare("PRAGMA table_info(user_preferences)").all().some(column => column.name === "monthly_email_since")) {
        db.exec(`ALTER TABLE user_preferences ADD COLUMN monthly_email_since TEXT;
          UPDATE user_preferences SET monthly_email_since = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE monthly_email = 1;`);
      }
      db.exec("PRAGMA user_version = 6; COMMIT;");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  if (schemaVersion < 7) {
    db.exec("BEGIN IMMEDIATE");
    try {
      db.exec(`
        INSERT OR IGNORE INTO workspace_activity_totals (workspace, submissions, spam)
        SELECT workspace, sum(submissions), sum(spam)
        FROM (
          SELECT workspace, count AS submissions, 0 AS spam FROM usage
          UNION ALL
          SELECT workspace, 0 AS submissions, count AS spam FROM spam_usage
        )
        GROUP BY workspace;
        PRAGMA user_version = 7; COMMIT;
      `);
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  if (schemaVersion < 11) {
    db.exec("BEGIN IMMEDIATE");
    try {
      if (!db.prepare("PRAGMA table_info(dispatch_jobs)").all().some(column => column.name === "lease_token")) {
        db.exec("ALTER TABLE dispatch_jobs ADD COLUMN lease_token TEXT");
      }
      db.exec(pipelineSchema);
      db.exec("PRAGMA user_version = 11; COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  if (schemaVersion < 12) {
    db.exec("BEGIN IMMEDIATE");
    try {
      db.exec(archivedFormActivitySchema);
      db.exec("PRAGMA user_version = 12; COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  if (schemaVersion < 13) {
    db.exec("BEGIN IMMEDIATE");
    try {
      if (!db.prepare("PRAGMA table_info(submissions)").all().some(column => column.name === "attribution")) {
        db.exec("ALTER TABLE submissions ADD COLUMN attribution TEXT");
      }
      db.exec("PRAGMA user_version = 13; COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  if (schemaVersion < 14) {
    db.exec("BEGIN IMMEDIATE");
    try {
      db.exec(detachedGoogleSheetsTabsSchema);
      db.exec("PRAGMA user_version = 14; COMMIT;");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  if (schemaVersion < 15) {
    db.exec("BEGIN IMMEDIATE");
    try {
      if (!db.prepare("PRAGMA table_info(read_api_keys)").all().some(column => column.name === "revoked_at")) {
        db.exec("ALTER TABLE read_api_keys ADD COLUMN revoked_at TEXT");
      }
      db.exec("PRAGMA user_version = 15; COMMIT;");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  if (schemaVersion < 16) {
    db.exec("BEGIN IMMEDIATE");
    try {
      if (!db.prepare("PRAGMA table_info(memberships)").all().some(column => column.name === "active")) {
        db.exec("ALTER TABLE memberships ADD COLUMN active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1))");
      }
      db.exec("PRAGMA user_version = 16; COMMIT;");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  if (schemaVersion < 17) {
    db.exec("BEGIN IMMEDIATE");
    try {
      db.exec(workspaceActivityMinuteSchema);
      db.exec("PRAGMA user_version = 17; COMMIT;");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  installAttachmentQuota(db);

  function transaction(run) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = run();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

  return { db, ...payloads, transaction };
}
