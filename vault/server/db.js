'use strict';

const { Pool } = require('pg');
const { runtimeConfig } = require('./config/runtime');
const { getLogger } = require('./middleware/requestContext');

// Enable SSL for any non-localhost host (Railway, Render, Supabase, etc.)
function sslConfig() {
  try {
    const u = new URL(runtimeConfig.databaseUrl || '');
    const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1';
    return local ? false : { rejectUnauthorized: false };
  } catch (_) {
    return false;
  }
}

const pool = new Pool({
  connectionString: runtimeConfig.databaseUrl,
  ssl: sslConfig(),
  max: 10,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 10000,
});

// Slow-query + failure logging, shared by pool.query and every transaction
// client's client.query (see below) — one implementation, two call sites,
// so `pool.query(...)` and `const client = await pool.connect(); client.query(...)`
// get identical tracing with no call-site changes needed anywhere.
//
// Must preserve pg's full query() call contract, not just the (text, params)
// promise shape app code uses — pg-pool's OWN internal single-shot query
// implementation calls `client.query(text, values, callback)` (3-arg
// callback style) to run POOL.query(). An earlier version of this wrapper
// only forwarded (text, params) to the real query fn, silently dropping
// that callback — the real query still ran but pg-pool's internal resolver
// never got its result, so pool.query() (and the whole app on boot) hung
// forever. Detecting a trailing callback and preserving it exactly is what
// fixes that.
const SLOW_QUERY_MS = 200;
function logQueryOutcome(queryText, start, err, result) {
  const duration = Date.now() - start;
  if (err) {
    getLogger().error({ query: (queryText || '').slice(0, 200), err: err.message }, 'query failed');
  } else if (duration > SLOW_QUERY_MS) {
    getLogger().warn({ query: (queryText || '').slice(0, 200), duration, rows: result?.rowCount }, 'slow query');
  }
}
function tracedQueryFn(rawQueryFn) {
  return function tracedQuery(...args) {
    const text = args[0];
    const queryText = typeof text === 'string' ? text : text?.text;
    const start = Date.now();
    const lastArg = args[args.length - 1];

    if (typeof lastArg === 'function') {
      // Callback style — pass everything through unchanged except wrapping
      // the callback itself, so pg-pool's internal usage keeps working.
      const cb = lastArg;
      const wrappedCb = (err, result) => {
        logQueryOutcome(queryText, start, err, result);
        cb(err, result);
      };
      return rawQueryFn(...args.slice(0, -1), wrappedCb);
    }

    // Promise style (every app call site).
    return (async () => {
      try {
        const result = await rawQueryFn(...args);
        logQueryOutcome(queryText, start, null, result);
        return result;
      } catch (err) {
        logQueryOutcome(queryText, start, err);
        throw err;
      }
    })();
  };
}

// Wrap pool.query in place — every existing call site (`pool.query(...)`
// across ~100 route/service files) gets this for free.
pool.query = tracedQueryFn(pool.query.bind(pool));

// Wrap pool.connect() so every transaction client's own .query() (the
// BEGIN/INSERT/COMMIT pattern used throughout finance.js, deals.js, etc.)
// gets the same tracing — previously this bypassed it entirely since
// client.query is a separate method from pool.query.
//
// pg-pool's connect(cb) has a dual contract: promise-based when called with
// no args (what every app call site here does), but pg-pool's OWN internal
// Pool.prototype.query() calls `this.connect(callback)` in callback style to
// implement single-shot queries — so both styles must be supported, or
// pool.query() itself breaks (its internal connect() call would receive a
// promise-shaped return value it doesn't expect, and never receive its
// client via the callback it passed).
function patchClient(client) {
  if (client && !client.__traced) {
    client.query = tracedQueryFn(client.query.bind(client));
    client.__traced = true;
  }
  return client;
}
const rawConnect = pool.connect.bind(pool);
pool.connect = function tracedConnect(cb) {
  if (typeof cb === 'function') {
    return rawConnect((err, client, done) => cb(err, patchClient(client), done));
  }
  return rawConnect().then(patchClient);
};

// ── Contract Review enum keys ──────────────────────────────────────────────────
// Single source of truth for contracts.contractType / contract_parties.role's
// CHECK constraint values, interpolated directly into the migration SQL below
// AND exported for server/index.js's startup assertion that these match
// server/services/contractReview/playbooks.js's keys exactly (docs/contract-review-spec.md,
// Round 4 item 7) — one JS array, not two hand-kept-in-sync lists.
const CONTRACT_TYPE_KEYS = [
  'nda', 'msa', 'sow', 'lease', 'employment', 'consulting',
  'license', 'purchase', 'partnership', 'loan', 'other',
];
const PARTY_ROLE_KEYS = [
  'vendor', 'customer', 'employer', 'employee', 'licensor', 'licensee',
  'landlord', 'tenant', 'lender', 'borrower', 'guarantor', 'other',
];

// ── Schema initialisation ──────────────────────────────────────────────────────

async function initSchema() {
  // the database's clock when this boot's schema set-up began: jobs created before it belong to an earlier process (see code_map_runs)
  const { rows: [{ now: schemaStartedAt }] } = await pool.query('SELECT NOW() AS now');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // ── Users & auth ──────────────────────────────────────────────────────────
    await client.query(`
      CREATE TABLE IF NOT EXISTS users (
        id            SERIAL PRIMARY KEY,
        email         TEXT NOT NULL UNIQUE,
        "passwordHash" TEXT NOT NULL,
        "isAdmin"     BOOLEAN NOT NULL DEFAULT FALSE,
        "mustChangePassword" BOOLEAN NOT NULL DEFAULT FALSE,
        "createdAt"   TIMESTAMPTZ DEFAULT NOW()
      )
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS auth_sessions (
        token       TEXT PRIMARY KEY,
        "userId"    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        "expiresAt" TIMESTAMPTZ NOT NULL,
        "createdAt" TIMESTAMPTZ DEFAULT NOW()
      )
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS password_resets (
        id          SERIAL PRIMARY KEY,
        token       TEXT NOT NULL UNIQUE,
        email       TEXT NOT NULL,
        "expiresAt" TIMESTAMPTZ NOT NULL,
        "createdAt" TIMESTAMPTZ DEFAULT NOW()
      )
    `);

    // Two-step login: a right password makes one of these, not a session (docs/two-step-login.md).
    // Security records: no recycle bin.
    await client.query(`
      CREATE TABLE IF NOT EXISTS auth_login_challenges (
        id            TEXT PRIMARY KEY,
        "userId"      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        method        TEXT NOT NULL,
        "codeHash"    TEXT,
        attempts      INTEGER NOT NULL DEFAULT 0,
        "resendCount" INTEGER NOT NULL DEFAULT 0,
        "lastSentAt"  TIMESTAMPTZ,
        "expiresAt"   TIMESTAMPTZ NOT NULL,
        "usedAt"      TIMESTAMPTZ,
        ip            TEXT,
        "userAgent"   TEXT,
        "createdAt"   TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_auth_challenges_user ON auth_login_challenges("userId")`);
    await client.query(`
      CREATE TABLE IF NOT EXISTS auth_trusted_devices (
        id            SERIAL PRIMARY KEY,
        "userId"      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        "tokenHash"   TEXT NOT NULL UNIQUE,
        label         TEXT,
        "lastIp"      TEXT,
        "lastUsedAt"  TIMESTAMPTZ,
        "expiresAt"   TIMESTAMPTZ NOT NULL,
        "createdAt"   TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_auth_devices_user ON auth_trusted_devices("userId")`);
    // Admins' authenticator app: secret encrypted with AUTH_ENCRYPTION_KEY (AES-256-GCM); enabledAt NULL until the first code is confirmed
    await client.query(`
      CREATE TABLE IF NOT EXISTS auth_totp (
        "userId"      INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        "secretEnc"   TEXT NOT NULL,
        "enabledAt"   TIMESTAMPTZ,
        "lastStep"    BIGINT
      )
    `);
    await client.query(`
      CREATE TABLE IF NOT EXISTS auth_backup_codes (
        id            SERIAL PRIMARY KEY,
        "userId"      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        "codeHash"    TEXT NOT NULL,
        "usedAt"      TIMESTAMPTZ,
        "createdAt"   TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_auth_backup_codes_user ON auth_backup_codes("userId")`);

    // ── Organisation ──────────────────────────────────────────────────────────
    await client.query(`
      CREATE TABLE IF NOT EXISTS folders (
        id          SERIAL PRIMARY KEY,
        name        TEXT NOT NULL,
        "createdAt" TIMESTAMPTZ DEFAULT NOW()
      )
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS personas (
        id             SERIAL PRIMARY KEY,
        name           TEXT NOT NULL,
        description    TEXT,
        "systemPrompt" TEXT NOT NULL,
        "createdAt"    TIMESTAMPTZ DEFAULT NOW(),
        "updatedAt"    TIMESTAMPTZ DEFAULT NOW()
      )
    `);

    // folderId / personaId kept as plain integers (no FK) — same as SQLite
    await client.query(`
      CREATE TABLE IF NOT EXISTS projects (
        id                 SERIAL PRIMARY KEY,
        name               TEXT NOT NULL,
        goal               TEXT,
        problem            TEXT,
        audience           TEXT,
        "techStack"        TEXT,
        constraints        TEXT,
        "successCriteria"  TEXT,
        tone               TEXT,
        notes              TEXT,
        "createdAt"        TIMESTAMPTZ DEFAULT NOW(),
        "updatedAt"        TIMESTAMPTZ DEFAULT NOW(),
        "sortOrder"        INTEGER DEFAULT 0,
        model              TEXT,
        "projectType"      TEXT,
        "typeConfig"       TEXT,
        "folderId"         INTEGER,
        "personaId"        INTEGER
      )
    `);

    // ── Content stores ────────────────────────────────────────────────────────
    // The Memory tool was removed 2026-11-30; drop its table (no other table refers to it).
    await client.query(`DROP TABLE IF EXISTS memory`);

    await client.query(`
      CREATE TABLE IF NOT EXISTS prompts (
        id          SERIAL PRIMARY KEY,
        title       TEXT NOT NULL,
        content     TEXT NOT NULL,
        tags        TEXT DEFAULT '',
        "projectId" INTEGER REFERENCES projects(id) ON DELETE SET NULL,
        "createdAt" TIMESTAMPTZ DEFAULT NOW(),
        "updatedAt" TIMESTAMPTZ DEFAULT NOW()
      )
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS pinned_urls (
        id              SERIAL PRIMARY KEY,
        "projectId"     INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        url             TEXT NOT NULL,
        title           TEXT,
        content         TEXT,
        "isYoutube"     BOOLEAN DEFAULT FALSE,
        "createdAt"     TIMESTAMPTZ DEFAULT NOW(),
        "lastFetchedAt" TIMESTAMPTZ DEFAULT NOW()
      )
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS files (
        id              SERIAL PRIMARY KEY,
        "projectId"     INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        name            TEXT NOT NULL,
        size            INTEGER,
        mimetype        TEXT,
        path            TEXT NOT NULL,
        "extractedText" TEXT,
        "aiDescription" TEXT,
        "aiSummary"     TEXT,
        "uploadedAt"    TIMESTAMPTZ DEFAULT NOW(),
        pinned          INTEGER DEFAULT 0
      )
    `);

    // Idempotent column additions — safe to run on every boot
    await client.query(`ALTER TABLE files ADD COLUMN IF NOT EXISTS "anthropicFileId" TEXT`);
    // A PDF upload keeps only its extracted text and stores path = NULL (files.js); the column was NOT NULL.
    await client.query(`ALTER TABLE files ALTER COLUMN path DROP NOT NULL`);
    await client.query(`ALTER TABLE pinned_urls ADD COLUMN IF NOT EXISTS "lastFetchedAt" TIMESTAMPTZ DEFAULT NOW()`);
    await client.query(`ALTER TABLE pinned_urls ADD COLUMN IF NOT EXISTS "isYoutube" BOOLEAN DEFAULT FALSE`);
    await client.query(`ALTER TABLE projects ADD COLUMN IF NOT EXISTS "archived_at" TIMESTAMPTZ DEFAULT NULL`);
    await client.query(`ALTER TABLE pinned_urls ADD COLUMN IF NOT EXISTS "transcript_summary" TEXT DEFAULT NULL`);
    await client.query(`ALTER TABLE projects ADD COLUMN IF NOT EXISTS "startDate" DATE DEFAULT NULL`);
    await client.query(`ALTER TABLE projects ADD COLUMN IF NOT EXISTS "targetEndDate" DATE DEFAULT NULL`);
    // A client project's dates can follow its plans (server/services/projectPlanDates.js, docs/plans.md "Project dates"): the preference, whether the
    // dates now showing came from the plans, and the dates the person typed, kept while the plans' dates are shown and put back afterwards.
    await client.query(`ALTER TABLE projects ADD COLUMN IF NOT EXISTS "datesFollowPlans" BOOLEAN NOT NULL DEFAULT TRUE`);
    await client.query(`ALTER TABLE projects ADD COLUMN IF NOT EXISTS "datesDerived" BOOLEAN NOT NULL DEFAULT FALSE`);
    await client.query(`ALTER TABLE projects ADD COLUMN IF NOT EXISTS "ownStartDate" DATE DEFAULT NULL`);
    await client.query(`ALTER TABLE projects ADD COLUMN IF NOT EXISTS "ownTargetEndDate" DATE DEFAULT NULL`);
    await client.query(`ALTER TABLE projects ALTER COLUMN model DROP DEFAULT`);

    // ── Client projects (additive, nullable) ───────────────────────────────────
    // A "client project" is a project with projectType = 'client'. clientStatus is NULL for
    // every other project. See server/routes/clientProjects.js. Nothing here touches
    // clients, client_contacts, client_billing_details or any fin_ table.
    await client.query(`ALTER TABLE projects ADD COLUMN IF NOT EXISTS "clientStatus" TEXT DEFAULT NULL`);
    await client.query(`
      DO $$ BEGIN
        ALTER TABLE projects ADD CONSTRAINT projects_clientstatus_check
          CHECK ("clientStatus" IS NULL OR "clientStatus" IN ('active','waiting','done'));
      EXCEPTION WHEN duplicate_object THEN NULL;
      END $$;
    `);
    // Raw media and other large things are kept as a pointer to where they really live
    // (a URL or a plain path), never uploaded. Not fetched, not read.
    await client.query(`
      CREATE TABLE IF NOT EXISTS project_links (
        id          SERIAL PRIMARY KEY,
        "userId"    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        "projectId" INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        label       TEXT NOT NULL,
        location    TEXT NOT NULL,
        kind        TEXT NOT NULL DEFAULT 'other'
                    CHECK (kind IN ('raw','delivered','reference','other')),
        note        TEXT,
        "createdAt" TIMESTAMPTZ DEFAULT NOW()
      )
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_project_links_project ON project_links("projectId")`);

    // ── News Digest ───────────────────────────────────────────────────────────
    await client.query(`
      CREATE TABLE IF NOT EXISTS news_topics (
        id            SERIAL PRIMARY KEY,
        "userId"      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        title         TEXT NOT NULL,
        keywords      TEXT DEFAULT '',
        "sourceGroups" JSONB, -- optional array of group names (server/services/newsAggregationService.js
                              -- DEFAULT_SOURCE_GROUPS keys) to restrict this topic's article fetch to;
                              -- NULL/empty = search every enabled source (original, unscoped behavior)
        template      TEXT NOT NULL DEFAULT 'perspectives'
                        CHECK (template IN ('perspectives', 'digest')), -- editable any time (see
                        -- server/routes/newsDigest.js PUT /topics/:id); rendering keys off what's
                        -- actually in each cached day's analysis JSON, not this current setting,
                        -- so a switch never breaks already-generated days
        "sortOrder"   INTEGER DEFAULT 0,
        active        BOOLEAN DEFAULT true,
        "createdAt"   TIMESTAMPTZ DEFAULT NOW()
      )
    `);
    await client.query(`ALTER TABLE news_topics ADD COLUMN IF NOT EXISTS "sourceGroups" JSONB`);
    await client.query(`ALTER TABLE news_topics ADD COLUMN IF NOT EXISTS template TEXT NOT NULL DEFAULT 'perspectives'`);
    await client.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint WHERE conname = 'news_topics_template_check'
        ) THEN
          ALTER TABLE news_topics ADD CONSTRAINT news_topics_template_check CHECK (template IN ('perspectives', 'digest'));
        END IF;
      END $$
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS news_digests (
        id            SERIAL PRIMARY KEY,
        "userId"      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        date          DATE NOT NULL,
        "generatedAt" TIMESTAMPTZ DEFAULT NOW(),
        UNIQUE("userId", date)
      )
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS news_digest_topics (
        id        SERIAL PRIMARY KEY,
        "digestId" INTEGER NOT NULL REFERENCES news_digests(id) ON DELETE CASCADE,
        "topicId"  INTEGER NOT NULL REFERENCES news_topics(id) ON DELETE CASCADE,
        articles   JSONB DEFAULT '[]',
        analysis   JSONB DEFAULT '{}',
        "createdAt" TIMESTAMPTZ DEFAULT NOW()
      )
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS news_digest_context (
        id          SERIAL PRIMARY KEY,
        "userId"    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        "topicId"   INTEGER NOT NULL REFERENCES news_topics(id) ON DELETE CASCADE,
        date        DATE NOT NULL,
        commentary  TEXT DEFAULT '',
        "updatedAt" TIMESTAMPTZ DEFAULT NOW(),
        UNIQUE("userId", "topicId", date)
      )
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS news_chat (
        id          SERIAL PRIMARY KEY,
        "topicId"   INTEGER NOT NULL REFERENCES news_topics(id) ON DELETE CASCADE,
        "userId"    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        role        TEXT NOT NULL CHECK(role IN ('user', 'assistant')),
        content     TEXT NOT NULL,
        "createdAt" TIMESTAMPTZ DEFAULT NOW()
      )
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_news_chat_topic ON news_chat("topicId", "createdAt")
    `);

    // ── Chat ──────────────────────────────────────────────────────────────────
    await client.query(`
      CREATE TABLE IF NOT EXISTS sessions (
        "sessionId"      TEXT PRIMARY KEY,
        "projectId"      INTEGER REFERENCES projects(id) ON DELETE CASCADE,
        title            TEXT,
        "isSummarized"   INTEGER DEFAULT 0,
        "summaryContent" TEXT,
        "summarizedAt"   TIMESTAMPTZ,
        "createdAt"      TIMESTAMPTZ DEFAULT NOW(),
        "updatedAt"      TIMESTAMPTZ DEFAULT NOW(),
        "deletedAt"      TIMESTAMPTZ,
        starred          INTEGER DEFAULT 0,
        "inputTokens"    INTEGER DEFAULT 0,
        "outputTokens"   INTEGER DEFAULT 0,
        "personaId"      INTEGER,
        "branchedFrom"   TEXT
      )
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS messages (
        id          SERIAL PRIMARY KEY,
        "sessionId" TEXT NOT NULL,
        "projectId" INTEGER REFERENCES projects(id) ON DELETE CASCADE,
        role        TEXT NOT NULL CHECK(role IN ('user', 'assistant')),
        content     TEXT NOT NULL,
        "createdAt" TIMESTAMPTZ DEFAULT NOW()
      )
    `);

    // Optional structured chat card (Vault-native A2UI v1.0-shaped envelope). Kept separate from
    // content so plain Markdown replies and search indexing are unchanged.
    await client.query('ALTER TABLE messages ADD COLUMN IF NOT EXISTS "uiData" JSONB');

    // Every visual card issued, from any tool (chat now; Tickets, Notes, Home, Plans later), so one route can check and act on any card
    // (docs/cards.md). A chat card is also kept on its message ("uiData") for display; cards made before this table are adopted on
    // first use. One row per person and surface.
    await client.query(`
      CREATE TABLE IF NOT EXISTS vault_cards (
        id           SERIAL PRIMARY KEY,
        "userId"     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        "surfaceId"  TEXT NOT NULL,
        host         TEXT NOT NULL,
        "hostRef"    TEXT,
        kind         TEXT NOT NULL,
        envelope     JSONB NOT NULL,
        "createdAt"  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        "updatedAt"  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE ("userId", "surfaceId")
      )
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS wellbeing_attempts (
        id                       SERIAL PRIMARY KEY,
        "userId"                 INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        "questionnaireVersion"   TEXT NOT NULL,
        answers                  JSONB NOT NULL,
        "totalScore"             INTEGER NOT NULL,
        band                     TEXT NOT NULL,
        "bandLabel"              TEXT NOT NULL,
        analysis                 JSONB NOT NULL,
        "safetyFlag"             BOOLEAN DEFAULT FALSE,
        "suicidalThoughtScore"   INTEGER DEFAULT 0,
        "createdAt"              TIMESTAMPTZ DEFAULT NOW()
      )
    `);

    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_wellbeing_attempts_user_created
      ON wellbeing_attempts("userId", "createdAt" DESC)
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS gad7_attempts (
        id                       SERIAL PRIMARY KEY,
        "userId"                 INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        "questionnaireVersion"   TEXT NOT NULL,
        answers                  JSONB NOT NULL,
        "totalScore"             INTEGER NOT NULL,
        band                     TEXT NOT NULL,
        "bandLabel"              TEXT NOT NULL,
        analysis                 JSONB NOT NULL,
        "createdAt"              TIMESTAMPTZ DEFAULT NOW()
      )
    `);

    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_gad7_attempts_user_created
      ON gad7_attempts("userId", "createdAt" DESC)
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS panas_attempts (
        id                       SERIAL PRIMARY KEY,
        "userId"                 INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        "questionnaireVersion"   TEXT NOT NULL,
        answers                  JSONB NOT NULL,
        "scaleScores"            JSONB NOT NULL,
        analysis                 JSONB NOT NULL,
        "createdAt"              TIMESTAMPTZ DEFAULT NOW()
      )
    `);

    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_panas_attempts_user_created
      ON panas_attempts("userId", "createdAt" DESC)
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS asrs5_attempts (
        id                       SERIAL PRIMARY KEY,
        "userId"                 INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        "questionnaireVersion"   TEXT NOT NULL,
        answers                  JSONB NOT NULL,
        "totalScore"             INTEGER NOT NULL,
        band                     TEXT NOT NULL,
        "bandLabel"              TEXT NOT NULL,
        "scaleScores"            JSONB NOT NULL,
        analysis                 JSONB NOT NULL,
        "createdAt"              TIMESTAMPTZ DEFAULT NOW()
      )
    `);

    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_asrs5_attempts_user_created
      ON asrs5_attempts("userId", "createdAt" DESC)
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS ipip_neo_attempts (
        id                       SERIAL PRIMARY KEY,
        "userId"                 INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        "questionnaireVersion"   TEXT NOT NULL,
        answers                  JSONB NOT NULL,
        "facetScores"            JSONB NOT NULL,
        "domainScores"           JSONB NOT NULL,
        analysis                 JSONB NOT NULL,
        "createdAt"              TIMESTAMPTZ DEFAULT NOW()
      )
    `);

    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_ipip_neo_attempts_user_created
      ON ipip_neo_attempts("userId", "createdAt" DESC)
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS hexaco_attempts (
        id                       SERIAL PRIMARY KEY,
        "userId"                 INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        "questionnaireVersion"   TEXT NOT NULL,
        answers                  JSONB NOT NULL,
        "domainScores"           JSONB NOT NULL,
        analysis                 JSONB NOT NULL,
        "createdAt"              TIMESTAMPTZ DEFAULT NOW()
      )
    `);

    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_hexaco_attempts_user_created
      ON hexaco_attempts("userId", "createdAt" DESC)
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS cerq_attempts (
        id                       SERIAL PRIMARY KEY,
        "userId"                 INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        "questionnaireVersion"   TEXT NOT NULL,
        answers                  JSONB NOT NULL,
        "scaleScores"            JSONB NOT NULL,
        analysis                 JSONB NOT NULL,
        "createdAt"              TIMESTAMPTZ DEFAULT NOW()
      )
    `);

    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_cerq_attempts_user_created
      ON cerq_attempts("userId", "createdAt" DESC)
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS cope_attempts (
        id                       SERIAL PRIMARY KEY,
        "userId"                 INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        "questionnaireVersion"   TEXT NOT NULL,
        answers                  JSONB NOT NULL,
        "scaleScores"            JSONB NOT NULL,
        analysis                 JSONB NOT NULL,
        "createdAt"              TIMESTAMPTZ DEFAULT NOW()
      )
    `);

    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_cope_attempts_user_created
      ON cope_attempts("userId", "createdAt" DESC)
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS wellbeing_combined_reports (
        id                       SERIAL PRIMARY KEY,
        "userId"                 INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        variant                  TEXT NOT NULL,
        "sourceKey"              TEXT NOT NULL,
        "sourceAttempts"         JSONB NOT NULL,
        profile                  JSONB NOT NULL,
        "createdAt"              TIMESTAMPTZ DEFAULT NOW(),
        "updatedAt"              TIMESTAMPTZ DEFAULT NOW(),
        UNIQUE ("userId", variant, "sourceKey")
      )
    `);

    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_wellbeing_combined_reports_user_variant_updated
      ON wellbeing_combined_reports("userId", variant, "updatedAt" DESC)
    `);

    // ── AI features ───────────────────────────────────────────────────────────
    await client.query(`
      CREATE TABLE IF NOT EXISTS debates (
        id          SERIAL PRIMARY KEY,
        "debateId"  TEXT NOT NULL UNIQUE,
        topic       TEXT NOT NULL,
        "modelA"    TEXT NOT NULL,
        "modelB"    TEXT NOT NULL,
        rounds      TEXT DEFAULT '[]',
        "projectId" INTEGER REFERENCES projects(id) ON DELETE SET NULL,
        "createdAt" TIMESTAMPTZ DEFAULT NOW()
      )
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS comparisons (
        id          SERIAL PRIMARY KEY,
        "projectId" INTEGER REFERENCES projects(id) ON DELETE SET NULL,
        "docAName"  TEXT,
        "docBName"  TEXT,
        mode        TEXT,
        model       TEXT,
        result      TEXT,
        "createdAt" TIMESTAMPTZ DEFAULT NOW()
      )
    `);

    // ── Config & logs ─────────────────────────────────────────────────────────
    await client.query(`
      CREATE TABLE IF NOT EXISTS settings (
        key   TEXT PRIMARY KEY,
        value TEXT
      )
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS workspace_settings (
        key         TEXT PRIMARY KEY,
        value       TEXT NOT NULL,
        "updatedAt" TIMESTAMPTZ DEFAULT NOW()
      )
    `);

    // the Cellar Planner lite "Photo" tab was removed; its table (AI photos, nothing else) may exist from an earlier deploy
    await client.query('DROP TABLE IF EXISTS cellar_lite_photos');

    await client.query(`
      CREATE TABLE IF NOT EXISTS search_logs (
        id          SERIAL PRIMARY KEY,
        query       TEXT,
        "createdAt" TIMESTAMPTZ DEFAULT NOW()
      )
    `);

    // ── Goals (created before tasks so keyResultId FK can be added after) ─────
    await client.query(`
      CREATE TABLE IF NOT EXISTS objectives (
        id                  SERIAL PRIMARY KEY,
        title               TEXT NOT NULL,
        description         TEXT,
        timeframe           TEXT,
        status              TEXT DEFAULT 'active',
        color               TEXT DEFAULT '#6366f1',
        "createdAt"         TIMESTAMPTZ DEFAULT NOW(),
        "updatedAt"         TIMESTAMPTZ DEFAULT NOW(),
        "renewalDimension"  TEXT DEFAULT NULL
      )
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS key_results (
        id             SERIAL PRIMARY KEY,
        "objectiveId"  INTEGER NOT NULL REFERENCES objectives(id) ON DELETE CASCADE,
        title          TEXT NOT NULL,
        "targetValue"  REAL NOT NULL DEFAULT 100,
        "currentValue" REAL NOT NULL DEFAULT 0,
        unit           TEXT DEFAULT '%',
        status         TEXT DEFAULT 'active',
        "dueDate"      TEXT,
        "createdAt"    TIMESTAMPTZ DEFAULT NOW(),
        "updatedAt"    TIMESTAMPTZ DEFAULT NOW()
      )
    `);

    // ── Tasks ─────────────────────────────────────────────────────────────────
    // "order" is a reserved word — kept quoted throughout.
    // keyResultId defined without FK here; constraint added below after key_results exists.
    await client.query(`
      CREATE TABLE IF NOT EXISTS tasks (
        id                  SERIAL PRIMARY KEY,
        title               TEXT NOT NULL,
        notes               TEXT,
        status              TEXT NOT NULL DEFAULT 'todo'   CHECK(status   IN ('todo','in-progress','done')),
        priority            TEXT NOT NULL DEFAULT 'medium' CHECK(priority IN ('high','medium','low')),
        category            TEXT,
        "projectId"         INTEGER REFERENCES projects(id) ON DELETE SET NULL,
        "parentTaskId"      INTEGER REFERENCES tasks(id) ON DELETE CASCADE,
        "dueDate"           TEXT,
        "createdAt"         TIMESTAMPTZ DEFAULT NOW(),
        "updatedAt"         TIMESTAMPTZ DEFAULT NOW(),
        "order"             INTEGER DEFAULT 0,
        recurrence          TEXT DEFAULT 'none',
        "sourceSessionId"   TEXT DEFAULT NULL,
        "recurrenceConfig"  TEXT DEFAULT NULL,
        "recurrenceCount"   INTEGER DEFAULT 0,
        "shareToken"        TEXT DEFAULT NULL,
        "estimatedMinutes"  INTEGER DEFAULT NULL,
        "keyResultId"       INTEGER,
        "timeSpentMinutes"  INTEGER DEFAULT 0,
        "isUrgent"          INTEGER DEFAULT 0,
        "renewalDimension"  TEXT DEFAULT NULL,
        "isMilestone"       INTEGER DEFAULT 0
      )
    `);

    await client.query(`ALTER TABLE tasks ADD COLUMN IF NOT EXISTS "recurrenceGroupId" TEXT DEFAULT NULL`);
    await client.query(`ALTER TABLE tasks ADD COLUMN IF NOT EXISTS "activityStatus" TEXT NOT NULL DEFAULT 'none' CHECK("activityStatus" IN ('none','started','paused','waiting'))`);
    await client.query(`ALTER TABLE tasks ADD COLUMN IF NOT EXISTS "isMilestone" INTEGER DEFAULT 0`);
    // The note a task was made from (live to-dos, services/noteTodos.js). No foreign key, like attachments: a note waiting in the recycle bin keeps its link.
    await client.query(`ALTER TABLE tasks ADD COLUMN IF NOT EXISTS "sourceNoteId" INTEGER DEFAULT NULL`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_tasks_source_note ON tasks("sourceNoteId") WHERE "sourceNoteId" IS NOT NULL`);

    await client.query(`
      CREATE TABLE IF NOT EXISTS task_tags (
        id       SERIAL PRIMARY KEY,
        "taskId" INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
        tag      TEXT NOT NULL
      )
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS task_comments (
        id          SERIAL PRIMARY KEY,
        "taskId"    INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
        type        TEXT NOT NULL DEFAULT 'user' CHECK(type IN ('user', 'system')),
        content     TEXT NOT NULL,
        "createdAt" TIMESTAMPTZ DEFAULT NOW()
      )
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS task_templates (
        id          SERIAL PRIMARY KEY,
        name        TEXT NOT NULL,
        description TEXT,
        category    TEXT,
        priority    TEXT DEFAULT 'medium',
        recurrence  TEXT DEFAULT 'none',
        tags        TEXT DEFAULT '',
        "createdAt" TIMESTAMPTZ DEFAULT NOW(),
        "updatedAt" TIMESTAMPTZ DEFAULT NOW()
      )
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS template_subtasks (
        id           SERIAL PRIMARY KEY,
        "templateId" INTEGER NOT NULL REFERENCES task_templates(id) ON DELETE CASCADE,
        title        TEXT NOT NULL,
        "order"      INTEGER DEFAULT 0
      )
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS task_dependencies (
        id                SERIAL PRIMARY KEY,
        "taskId"          INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
        "blockedByTaskId" INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
        "createdAt"       TIMESTAMPTZ DEFAULT NOW(),
        UNIQUE("taskId", "blockedByTaskId")
      )
    `);

    // ── Plans (docs/plans.md) ─────────────────────────────────────────────────
    // A plan owns its steps. Steps are NOT rows in `tasks`, so nothing that reads tasks (digest, attention, dashboard, calendar) ever
    // sees them; a step reaches Tasks only when the person sends it, and plan_links records that (and every other link out of a plan).
    await client.query(`
      CREATE TABLE IF NOT EXISTS plans (
        id              SERIAL PRIMARY KEY,
        "userId"        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        title           TEXT NOT NULL,
        description     TEXT NOT NULL DEFAULT '',
        status          TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('draft','active','done','archived')),
        "startDate"     DATE,
        "targetEndDate" DATE,
        "workWeek"      TEXT NOT NULL DEFAULT 'weekdays' CHECK ("workWeek" IN ('weekdays','all')),
        "sourceKind"    TEXT,
        "sourceId"      TEXT,
        "createdAt"     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        "updatedAt"     TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_plans_user ON plans ("userId", "updatedAt" DESC)`);
    await client.query(`
      CREATE TABLE IF NOT EXISTS plan_steps (
        id              SERIAL PRIMARY KEY,
        "planId"        INTEGER NOT NULL REFERENCES plans(id) ON DELETE CASCADE,
        "userId"        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        title           TEXT NOT NULL,
        notes           TEXT NOT NULL DEFAULT '',
        "parentStepId"  INTEGER REFERENCES plan_steps(id) ON DELETE CASCADE,
        position        INTEGER NOT NULL DEFAULT 0,
        "startDate"     DATE,
        "durationDays"  INTEGER NOT NULL DEFAULT 1 CHECK ("durationDays" >= 0),
        "isMilestone"   BOOLEAN NOT NULL DEFAULT FALSE,
        status          TEXT NOT NULL DEFAULT 'todo' CHECK (status IN ('todo','in-progress','done')),
        "createdAt"     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        "updatedAt"     TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_plan_steps_plan ON plan_steps ("planId", position, id)`);
    await client.query(`
      CREATE TABLE IF NOT EXISTS plan_step_deps (
        id                 SERIAL PRIMARY KEY,
        "planId"           INTEGER NOT NULL REFERENCES plans(id) ON DELETE CASCADE,
        "stepId"           INTEGER NOT NULL REFERENCES plan_steps(id) ON DELETE CASCADE,
        "blockedByStepId"  INTEGER NOT NULL REFERENCES plan_steps(id) ON DELETE CASCADE,
        UNIQUE ("stepId", "blockedByStepId")
      )
    `);
    // Links from a plan, or one of its steps, to anything else in Vault: kind 'task' | 'note' | 'drawing' | 'sketch' | 'client' | 'event'...
    // "refId" is text so a link can point at any table's key. A step with no row here is not linked to anything.
    await client.query(`
      CREATE TABLE IF NOT EXISTS plan_links (
        id          SERIAL PRIMARY KEY,
        "userId"    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        "planId"    INTEGER NOT NULL REFERENCES plans(id) ON DELETE CASCADE,
        "stepId"    INTEGER REFERENCES plan_steps(id) ON DELETE CASCADE,
        kind        TEXT NOT NULL,
        "refId"     TEXT NOT NULL,
        label       TEXT NOT NULL DEFAULT '',
        "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_plan_links_plan ON plan_links ("planId", "stepId")`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_plan_links_ref ON plan_links ("userId", kind, "refId")`);
    // Non-working days and lag (2026-11-30). Existing plans get 'none' and no shutdowns, and links a lag of 0, so no date moves on deploy;
    // new plans are created with 'qld' by plans.create(). See docs/plans.md "Holidays, lag and the critical path".
    await client.query(`ALTER TABLE plans ADD COLUMN IF NOT EXISTS holidays TEXT NOT NULL DEFAULT 'none'`);
    await client.query(`ALTER TABLE plans ADD COLUMN IF NOT EXISTS shutdowns JSONB NOT NULL DEFAULT '[]'::jsonb`);
    await client.query(`ALTER TABLE plan_step_deps ADD COLUMN IF NOT EXISTS "lagDays" INTEGER NOT NULL DEFAULT 0`);
    // A template is a plan with "isTemplate" (2026-11-30): kept out of every list, the calendar layer, project dates, the attention list and Send to Tasks.
    await client.query(`ALTER TABLE plans ADD COLUMN IF NOT EXISTS "isTemplate" BOOLEAN NOT NULL DEFAULT FALSE`);
    // Draft with AI (2026-11-30, docs/plans.md "Draft with AI"): the brief a plan was drafted from and what was asked and assumed, so later
    // AI actions can re-read them; a step's AI (or typical) length estimate, cleared when the person sets the length; and the drafts themselves,
    // which hold everything until Create plan and are deleted after 30 days if never used.
    await client.query(`ALTER TABLE plans ADD COLUMN IF NOT EXISTS brief TEXT NOT NULL DEFAULT ''`);
    await client.query(`ALTER TABLE plans ADD COLUMN IF NOT EXISTS "briefAnswers" JSONB NOT NULL DEFAULT '{}'::jsonb`);
    await client.query(`ALTER TABLE plan_steps ADD COLUMN IF NOT EXISTS estimate JSONB`);
    await client.query(`
      CREATE TABLE IF NOT EXISTS plan_drafts (
        id           SERIAL PRIMARY KEY,
        "userId"     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        kind         TEXT NOT NULL DEFAULT 'new',
        stage        TEXT NOT NULL DEFAULT 'brief',
        setup        JSONB NOT NULL DEFAULT '{}'::jsonb,
        brief        TEXT NOT NULL DEFAULT '',
        files        JSONB NOT NULL DEFAULT '[]'::jsonb,
        questions    JSONB NOT NULL DEFAULT '[]'::jsonb,
        answers      JSONB NOT NULL DEFAULT '{}'::jsonb,
        proposal     JSONB,
        "createdAt"  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        "updatedAt"  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        "expiresAt"  TIMESTAMPTZ NOT NULL DEFAULT NOW() + INTERVAL '30 days'
      )
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_plan_drafts_user ON plan_drafts ("userId", "updatedAt" DESC)`);

    // ── Gmail ─────────────────────────────────────────────────────────────────
    await client.query(`
      CREATE TABLE IF NOT EXISTS gmail_tokens (
        id             SERIAL PRIMARY KEY,
        "userId"       INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
        "accessToken"  TEXT NOT NULL,
        "refreshToken" TEXT,
        "tokenType"    TEXT DEFAULT 'Bearer',
        "expiryDate"   BIGINT,
        scope          TEXT,
        email          TEXT,
        "createdAt"    TIMESTAMPTZ DEFAULT NOW(),
        "updatedAt"    TIMESTAMPTZ DEFAULT NOW()
      )
    `);

    // ── Notes ─────────────────────────────────────────────────────────────────
    await client.query(`
      CREATE TABLE IF NOT EXISTS notes (
        id         SERIAL PRIMARY KEY,
        user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL,
        title      TEXT NOT NULL DEFAULT 'Untitled',
        body       TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )
    `);

    // A note can belong to a client directly (no FK on purpose: the route checks the client
    // belongs to the same user, so this table never depends on the clients table).
    await client.query(`ALTER TABLE notes ADD COLUMN IF NOT EXISTS client_id INTEGER DEFAULT NULL`);

    // How a note was made: 'text' (typed) or 'voice' (recorded; only the words are kept, never the audio). The list shows an icon for 'voice'.
    await client.query(`ALTER TABLE notes ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'text'`);

    // Pinned notes sort to the top of the list; pinning never changes updated_at. NULL = not pinned.
    await client.query(`ALTER TABLE notes ADD COLUMN IF NOT EXISTS pinned_at TIMESTAMPTZ DEFAULT NULL`);

    // A reminder on a note (server/services/noteReminders.js): when, whether to also email, when the email went, when it was marked done.
    await client.query(`ALTER TABLE notes ADD COLUMN IF NOT EXISTS remind_at TIMESTAMPTZ DEFAULT NULL`);
    await client.query(`ALTER TABLE notes ADD COLUMN IF NOT EXISTS remind_email BOOLEAN NOT NULL DEFAULT FALSE`);
    await client.query(`ALTER TABLE notes ADD COLUMN IF NOT EXISTS reminder_sent_at TIMESTAMPTZ DEFAULT NULL`);
    await client.query(`ALTER TABLE notes ADD COLUMN IF NOT EXISTS reminder_done_at TIMESTAMPTZ DEFAULT NULL`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_notes_remind ON notes(remind_at) WHERE remind_at IS NOT NULL AND reminder_done_at IS NULL`);
    // A reminder that repeats (server/services/noteRepeat.js): how often ('none' | daily | weekdays | weekly | fortnightly | monthly | yearly), the
    // person's IANA time zone (so 9 am stays 9 am when the clocks change) and the day of the month it was set on (monthly/yearly keep it).
    await client.query(`ALTER TABLE notes ADD COLUMN IF NOT EXISTS remind_repeat TEXT NOT NULL DEFAULT 'none'`);
    await client.query(`ALTER TABLE notes ADD COLUMN IF NOT EXISTS remind_tz TEXT DEFAULT NULL`);
    await client.query(`ALTER TABLE notes ADD COLUMN IF NOT EXISTS remind_day SMALLINT DEFAULT NULL`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_notes_remind_repeat ON notes(remind_at) WHERE remind_repeat <> 'none' AND reminder_done_at IS NULL`);

    // Tags on notes: one row per (note, tag). Tags are stored normalised (server/services/noteTags.js), so a tag is its own key.
    // user_id is kept here too so tag lists and renames never have to join through notes.
    await client.query(`
      CREATE TABLE IF NOT EXISTS note_tags (
        note_id INTEGER NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        tag     TEXT NOT NULL,
        PRIMARY KEY (note_id, tag)
      )
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_note_tags_user_tag ON note_tags(user_id, tag)`);

    // Note templates (the person's own; the built-in ones live in the browser) and the daily note: one note per calendar day.
    // Earlier versions of a note (server/services/noteVersions.js). No foreign key to notes, like attachments: a note waiting in the recycle bin keeps its versions.
    await client.query(`
      CREATE TABLE IF NOT EXISTS note_versions (
        id        SERIAL PRIMARY KEY,
        note_id   INTEGER NOT NULL,
        user_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        title     TEXT NOT NULL DEFAULT '',
        body      TEXT NOT NULL DEFAULT '',
        saved_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        reason    TEXT NOT NULL DEFAULT 'edit'
      )
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_note_versions_note ON note_versions(note_id, saved_at DESC)`);

    await client.query(`
      CREATE TABLE IF NOT EXISTS note_templates (
        id         SERIAL PRIMARY KEY,
        user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name       TEXT NOT NULL,
        title      TEXT NOT NULL DEFAULT '',
        body       TEXT NOT NULL DEFAULT '',
        tags       TEXT[] NOT NULL DEFAULT '{}',
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_note_templates_user ON note_templates(user_id)`);
    await client.query(`ALTER TABLE notes ADD COLUMN IF NOT EXISTS daily_date DATE DEFAULT NULL`);
    await client.query(`CREATE UNIQUE INDEX IF NOT EXISTS idx_notes_user_daily ON notes(user_id, daily_date) WHERE daily_date IS NOT NULL`);

    // Saved views on Notes: a named combination of search, dates, project, client, tags and grouping (server/services/noteViews.js).
    await client.query(`
      CREATE TABLE IF NOT EXISTS note_views (
        id         SERIAL PRIMARY KEY,
        user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name       TEXT NOT NULL,
        filters    JSONB NOT NULL DEFAULT '{}',
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )
    `);
    await client.query(`CREATE UNIQUE INDEX IF NOT EXISTS idx_note_views_user_name ON note_views(user_id, lower(name))`);

    // "Ask your notes": the questions asked and the answers given, kept so a conversation can be read again (newest 100 per person).
    await client.query(`
      CREATE TABLE IF NOT EXISTS note_qa (
        id         SERIAL PRIMARY KEY,
        user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        question   TEXT NOT NULL,
        answer     TEXT NOT NULL,
        sources    JSONB NOT NULL DEFAULT '[]',
        scope      TEXT NOT NULL DEFAULT '',
        searched   TEXT NOT NULL DEFAULT '',
        stage      TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ DEFAULT NOW()
      )
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_note_qa_user ON note_qa(user_id, id DESC)`);
    // The linked projects, clients, tasks, deals and contact shown as a map under an answer (server/services/noteRelated.js).
    await client.query(`ALTER TABLE note_qa ADD COLUMN IF NOT EXISTS related JSONB NOT NULL DEFAULT '[]'`);

    // Meaning-based search for notes (server/services/noteEmbeddings.js): one embedding per note, as 32-bit floats in bytes (not a pgvector
    // column, so it works everywhere). content_hash = md5 of title + text when it was made; source = which embedding model made it.
    await client.query(`
      CREATE TABLE IF NOT EXISTS note_embeddings (
        note_id      INTEGER PRIMARY KEY REFERENCES notes(id) ON DELETE CASCADE,
        user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        source       TEXT NOT NULL,
        content_hash TEXT NOT NULL,
        embedding    BYTEA NOT NULL,
        updated_at   TIMESTAMPTZ DEFAULT NOW()
      )
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_note_embeddings_user ON note_embeddings(user_id)`);

    // The shared recycle bin (server/services/recycleBin, docs/recycle-bin.md). A snapshot of whatever a tool deleted, kept 30 days.
    await client.query(`
      CREATE TABLE IF NOT EXISTS recycle_bin (
        id           SERIAL PRIMARY KEY,
        "userId"     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        "entityType" TEXT NOT NULL,
        "entityId"   TEXT NOT NULL,
        title        TEXT NOT NULL DEFAULT '',
        detail       TEXT,
        payload      JSONB NOT NULL,
        "deletedAt"  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        "expiresAt"  TIMESTAMPTZ NOT NULL
      )
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_recycle_bin_user ON recycle_bin("userId", "deletedAt" DESC)`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_recycle_bin_expires ON recycle_bin("expiresAt")`);

    // ── Full-text search placeholder ──────────────────────────────────────────
    // The SQLite FTS5 virtual table is replaced with a plain table for now.
    // Phase 5 adds GIN indexes and converts queries to tsvector / plainto_tsquery.
    // projectId stored as TEXT to match existing write patterns (String(projectId)).
    await client.query(`
      CREATE TABLE IF NOT EXISTS search_index (
        id          SERIAL PRIMARY KEY,
        type        TEXT,
        "projectId" TEXT,
        title       TEXT,
        body        TEXT
      )
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS session_files (
        "sessionId" TEXT NOT NULL REFERENCES sessions("sessionId") ON DELETE CASCADE,
        "fileId"    INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
        PRIMARY KEY ("sessionId", "fileId")
      )
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS prompt_chains (
        id          SERIAL PRIMARY KEY,
        name        TEXT NOT NULL,
        description TEXT DEFAULT '',
        steps       TEXT NOT NULL DEFAULT '[]',
        "createdAt" TIMESTAMPTZ DEFAULT NOW(),
        "updatedAt" TIMESTAMPTZ DEFAULT NOW()
      )
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS bookmarks (
        id          SERIAL PRIMARY KEY,
        "messageId" INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
        "sessionId" TEXT NOT NULL REFERENCES sessions("sessionId") ON DELETE CASCADE,
        "createdAt" TIMESTAMPTZ DEFAULT NOW(),
        UNIQUE("messageId")
      )
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS agent_suggestions (
        id          SERIAL PRIMARY KEY,
        "userId"    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        category    TEXT NOT NULL DEFAULT 'other',
        status      TEXT NOT NULL DEFAULT 'new',
        title       TEXT NOT NULL,
        body        TEXT NOT NULL DEFAULT '',
        context     TEXT,
        source      TEXT,
        fingerprint TEXT,
        "createdAt" TIMESTAMPTZ DEFAULT NOW(),
        "updatedAt" TIMESTAMPTZ DEFAULT NOW()
      )
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS study_decks (
        id              SERIAL PRIMARY KEY,
        "userId"        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        title           TEXT NOT NULL DEFAULT '',
        kind            TEXT NOT NULL DEFAULT 'mixed',
        payload         JSONB NOT NULL DEFAULT '{}',
        "sessionId"     TEXT REFERENCES sessions("sessionId") ON DELETE SET NULL,
        "createdAt"     TIMESTAMPTZ DEFAULT NOW(),
        "updatedAt"     TIMESTAMPTZ DEFAULT NOW(),
        "listOrder"     INTEGER NOT NULL DEFAULT 0
      )
    `);
    await client.query(`ALTER TABLE study_decks ADD COLUMN IF NOT EXISTS "listOrder" INTEGER NOT NULL DEFAULT 0`);

    await client.query(`
      CREATE TABLE IF NOT EXISTS student_quizzes (
        id              SERIAL PRIMARY KEY,
        "userId"        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        title           TEXT NOT NULL DEFAULT '',
        category        TEXT NOT NULL DEFAULT '',
        topic           TEXT NOT NULL DEFAULT '',
        level           TEXT NOT NULL DEFAULT '1st year',
        "questionCount" INTEGER NOT NULL DEFAULT 10,
        "questionTypes" JSONB NOT NULL DEFAULT '[]',
        passmark        INTEGER NOT NULL DEFAULT 80,
        tags            TEXT[] NOT NULL DEFAULT '{}',
        "questionPool"  JSONB NOT NULL DEFAULT '[]',
        "createdAt"     TIMESTAMPTZ DEFAULT NOW(),
        "updatedAt"     TIMESTAMPTZ DEFAULT NOW()
      )
    `);
    await client.query(`ALTER TABLE student_quizzes ADD COLUMN IF NOT EXISTS "listOrder" INTEGER NOT NULL DEFAULT 0`);

    await client.query(`
      CREATE TABLE IF NOT EXISTS student_quiz_attempts (
        id                SERIAL PRIMARY KEY,
        "userId"          INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        "quizId"          INTEGER NOT NULL REFERENCES student_quizzes(id) ON DELETE CASCADE,
        "scorePercent"    NUMERIC(5,2) NOT NULL DEFAULT 0,
        "timeTakenMs"     INTEGER NOT NULL DEFAULT 0,
        passed            BOOLEAN NOT NULL DEFAULT FALSE,
        "questionResults" JSONB NOT NULL DEFAULT '[]',
        "performanceSummary" JSONB,
        "createdAt"       TIMESTAMPTZ DEFAULT NOW()
      )
    `);
    await client.query(`ALTER TABLE student_quiz_attempts ADD COLUMN IF NOT EXISTS "performanceSummary" JSONB`);

    // ── Font Customizer saved projects ──────────────────────────────────────
    // Stores the transform/kerning RECIPE, not a rendered font file — reopening
    // re-runs fetch+freeze against the same Google Font family and reapplies it.
    await client.query(`
      CREATE TABLE IF NOT EXISTS font_projects (
        id              SERIAL PRIMARY KEY,
        "userId"        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name            TEXT NOT NULL,
        "googleFont"    TEXT NOT NULL,
        recipe          JSONB NOT NULL DEFAULT '{}',
        "createdAt"     TIMESTAMPTZ DEFAULT NOW(),
        "updatedAt"     TIMESTAMPTZ DEFAULT NOW()
      )
    `);

    // ── CSS tool (Restyle) saved projects ────────────────────────────────────
    // Stores the sanitized HTML (head/body) + the ordered CSS entries as uploaded/pasted —
    // reopening re-runs them through the same auto-fix pass, never a rendered snapshot.
    await client.query(`
      CREATE TABLE IF NOT EXISTS restyle_projects (
        id              SERIAL PRIMARY KEY,
        "userId"        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name            TEXT NOT NULL,
        html            JSONB NOT NULL DEFAULT '{}',
        "cssEntries"    JSONB NOT NULL DEFAULT '[]',
        "createdAt"     TIMESTAMPTZ DEFAULT NOW(),
        "updatedAt"     TIMESTAMPTZ DEFAULT NOW()
      )
    `);
    // CSS tool: a public read-only preview link per saved page (random token; null = not shared), and the version history kept each time a
    // saved page is updated in place (newest 20 per page, see server/routes/restyle.js).
    await client.query(`ALTER TABLE restyle_projects ADD COLUMN IF NOT EXISTS "shareToken" TEXT`);
    await client.query(`CREATE UNIQUE INDEX IF NOT EXISTS idx_restyle_projects_share_token ON restyle_projects ("shareToken") WHERE "shareToken" IS NOT NULL`);
    await client.query(`
      CREATE TABLE IF NOT EXISTS restyle_project_versions (
        id              SERIAL PRIMARY KEY,
        "projectId"     INTEGER NOT NULL REFERENCES restyle_projects(id) ON DELETE CASCADE,
        "userId"        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name            TEXT NOT NULL,
        html            JSONB NOT NULL DEFAULT '{}',
        "cssEntries"    JSONB NOT NULL DEFAULT '[]',
        "createdAt"     TIMESTAMPTZ DEFAULT NOW()
      )
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_restyle_versions_project ON restyle_project_versions ("projectId", "createdAt" DESC)`);

    // ── Room Planner project library ─────────────────────────────────────────
    // Each user's saved planner projects: the planner's whole project JSON (all rooms) in one JSONB column.
    // "roomCount" and name are kept beside it so the list never has to read the data. See server/routes/roomProjects.js.
    await client.query(`
      CREATE TABLE IF NOT EXISTS room_projects (
        id            SERIAL PRIMARY KEY,
        "userId"      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name          TEXT NOT NULL,
        data          JSONB NOT NULL,
        "roomCount"   INTEGER NOT NULL DEFAULT 0,
        "createdAt"   TIMESTAMPTZ DEFAULT NOW(),
        "updatedAt"   TIMESTAMPTZ DEFAULT NOW()
      )
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_room_projects_user_updated ON room_projects ("userId", "updatedAt" DESC)
    `);

    // ── Garden Planner project library (same shape as room_projects) ─────────────
    await client.query(`
      CREATE TABLE IF NOT EXISTS garden_projects (
        id            SERIAL PRIMARY KEY,
        "userId"      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name          TEXT NOT NULL,
        data          JSONB NOT NULL,
        "plantCount"  INTEGER NOT NULL DEFAULT 0,
        location      TEXT NOT NULL DEFAULT '',
        "createdAt"   TIMESTAMPTZ DEFAULT NOW(),
        "updatedAt"   TIMESTAMPTZ DEFAULT NOW()
      )
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_garden_projects_user_updated ON garden_projects ("userId", "updatedAt" DESC)
    `);
    // ── Cellar Planner design library (same shape as garden_projects; list extras are worked out from the design data on save) ─────────────
    await client.query(`
      CREATE TABLE IF NOT EXISTS cellar_projects (
        id            SERIAL PRIMARY KEY,
        "userId"      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name          TEXT NOT NULL,
        data          JSONB NOT NULL,
        "runCount"    INTEGER NOT NULL DEFAULT 0,
        "rackUnits"   INTEGER NOT NULL DEFAULT 0,
        estimated     BOOLEAN NOT NULL DEFAULT FALSE,
        "createdAt"   TIMESTAMPTZ DEFAULT NOW(),
        "updatedAt"   TIMESTAMPTZ DEFAULT NOW()
      )
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_cellar_projects_user_updated ON cellar_projects ("userId", "updatedAt" DESC)
    `);
    // ── Route Tracer saved tracks (geometry = GeoJSON MultiLineString, one line per stroke; distance etc. computed server side) ─────────────
    await client.query(`
      CREATE TABLE IF NOT EXISTS route_tracks (
        id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        "userId"      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name          TEXT NOT NULL,
        notes         TEXT,
        color         TEXT NOT NULL DEFAULT '#E4572E',
        geometry      JSONB NOT NULL,
        "distanceM"   DOUBLE PRECISION NOT NULL,
        "pointCount"  INTEGER NOT NULL,
        bbox          DOUBLE PRECISION[] NOT NULL,
        "drawMode"    TEXT NOT NULL,
        "createdAt"   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        "updatedAt"   TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_route_tracks_user_created ON route_tracks ("userId", "createdAt" DESC, id DESC)
    `);
    // turn-by-turn directions that came with a planned route: [{ text, distanceM, durationS, type, pos:[lng,lat] }], null for a drawn or edited line
    await client.query(`ALTER TABLE route_tracks ADD COLUMN IF NOT EXISTS cues JSONB`);
    // Domain page: a saved "set" is one business idea with the names, the preferred name and every tool's result (services/domainSets.js)
    await client.query(`
      CREATE TABLE IF NOT EXISTS domain_sets (
        id          SERIAL PRIMARY KEY,
        "userId"    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name        TEXT NOT NULL,
        preferred   TEXT,
        data        JSONB NOT NULL DEFAULT '{}',
        "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_domain_sets_user ON domain_sets ("userId", "updatedAt" DESC)`);
    await client.query(`ALTER TABLE route_tracks ADD COLUMN IF NOT EXISTS favourite BOOLEAN NOT NULL DEFAULT FALSE`);
    // ── Graphics saved recipes: a named list of editing steps (settings only, never pictures) that can be re-run on any image or batch ──
    await client.query(`
      CREATE TABLE IF NOT EXISTS graphics_recipes (
        id          SERIAL PRIMARY KEY,
        "userId"    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name        TEXT NOT NULL,
        steps       JSONB NOT NULL,
        "outFormat" TEXT,
        "outQuality" INTEGER,
        "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_graphics_recipes_user ON graphics_recipes ("userId", "updatedAt" DESC)`);
    // ── Drawings (docs/drawings.md): one Excalidraw scene per row, owned by one person. `scene` is the scene as Excalidraw's own JSON text
    // (elements, appState and any pasted pictures), kept as TEXT so it comes back exactly as saved; the route checks it is valid and under
    // 6 MB. `thumbnail` is a small JPEG data URL for the list. Deleting goes through the shared recycle bin (adapters/drawings.js).
    await client.query(`
      CREATE TABLE IF NOT EXISTS drawings (
        id             SERIAL PRIMARY KEY,
        "userId"       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        title          TEXT NOT NULL,
        scene          TEXT NOT NULL,
        thumbnail      TEXT,
        "elementCount" INTEGER NOT NULL DEFAULT 0,
        "sceneBytes"   INTEGER NOT NULL DEFAULT 0,
        "createdAt"    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        "updatedAt"    TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_drawings_user ON drawings ("userId", "updatedAt" DESC)`);
    // Added later (2026-11-08): the look the drawing is in now. The pieces remember how they were drawn (customData in the scene), so the
    // person can flip between the two looks and get back exactly what they drew. Only the page changes the pieces; this says which look it is.
    await client.query(`ALTER TABLE drawings ADD COLUMN IF NOT EXISTS look TEXT NOT NULL DEFAULT 'sketch'`);
    // Added 2026-11-20: a person's own template (Save as template): a snapshot copy of a diagram, shown under New diagram instead of in the list.
    await client.query(`ALTER TABLE drawings ADD COLUMN IF NOT EXISTS "isTemplate" BOOLEAN NOT NULL DEFAULT false`);
    // The person's Excalidraw shape library (the board's Library panel), one row per person, as Excalidraw's own { libraryItems } JSON text.
    await client.query(`
      CREATE TABLE IF NOT EXISTS drawing_libraries (
        "userId"    INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        items       TEXT NOT NULL,
        "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    // ── Sketchbook (docs/sketchbook.md): cartoon pictures described in words and drawn by the image model, one picture per row, owned by
    // one person. `image` is the CURRENT picture as a data URL; `versions` is JSON text holding the last few earlier pictures (each with
    // the words that changed it) so a change can be taken back. Both stay out of the list query. Deleting goes through the shared
    // recycle bin (adapters/sketchbook.js).
    await client.query(`
      CREATE TABLE IF NOT EXISTS sketches (
        id            SERIAL PRIMARY KEY,
        "userId"      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        title         TEXT NOT NULL,
        description   TEXT NOT NULL DEFAULT '',
        style         TEXT NOT NULL DEFAULT 'pencil',
        "penColor"    TEXT NOT NULL DEFAULT 'black',
        image         TEXT NOT NULL,
        thumbnail     TEXT,
        width         INTEGER NOT NULL DEFAULT 0,
        height        INTEGER NOT NULL DEFAULT 0,
        seed          BIGINT,
        model         TEXT,
        versions      TEXT NOT NULL DEFAULT '[]',
        "changeCount" INTEGER NOT NULL DEFAULT 0,
        "createdAt"   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        "updatedAt"   TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_sketches_user ON sketches ("userId", "updatedAt" DESC)`);
    // Social media pack: paid AI redraws of a sketch for one social size each, JSON text { [sizeId]: { image, at, from } } (services/sketchbookPack.js).
    await client.query(`ALTER TABLE sketches ADD COLUMN IF NOT EXISTS "packRedraws" TEXT NOT NULL DEFAULT '{}'`);
    // ── Live TV (docs/live-tv.md): the channel list itself lives in memory (fetched daily from iptv-org); only each person's favourites and
    // whether each stream played for them are stored. "channelId" is iptv-org's id (e.g. ABCNews.au). Plays are trimmed to 300 per person.
    await client.query(`
      CREATE TABLE IF NOT EXISTS live_tv_favourites (
        "userId"    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        "channelId" TEXT NOT NULL,
        "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY ("userId", "channelId")
      )
    `);
    await client.query(`
      CREATE TABLE IF NOT EXISTS live_tv_plays (
        id          SERIAL PRIMARY KEY,
        "userId"    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        "channelId" TEXT NOT NULL,
        url         TEXT NOT NULL,
        ok          BOOLEAN NOT NULL,
        problem     TEXT,
        "playedAt"  TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_live_tv_plays_user ON live_tv_plays ("userId", "playedAt" DESC)`);
    // Live TV guide (services/liveTv/guide.js): programmes from the free i.mjh.nz guide files, shared by the workspace (public schedule
    // facts, no "userId"). Replaced per channel every 6 hours; kept from 3 hours ago to 8 days ahead. "titleKey" is the title reduced to
    // lower-case words, so search and favourite shows match "Doctor Who" and "doctor who!" alike.
    await client.query(`
      CREATE TABLE IF NOT EXISTS live_tv_programmes (
        id            BIGSERIAL PRIMARY KEY,
        "channelId"   TEXT NOT NULL,
        start         TIMESTAMPTZ NOT NULL,
        stop          TIMESTAMPTZ NOT NULL,
        title         TEXT NOT NULL,
        "subTitle"    TEXT NOT NULL DEFAULT '',
        description   TEXT NOT NULL DEFAULT '',
        category      TEXT NOT NULL DEFAULT '',
        episode       TEXT NOT NULL DEFAULT '',
        "titleKey"    TEXT NOT NULL,
        "fetchedAt"   TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_live_tv_programmes_channel ON live_tv_programmes ("channelId", start)`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_live_tv_programmes_title ON live_tv_programmes ("titleKey", start)`);
    // Favourite shows: a programme title a person wants to follow; "My shows" lists its upcoming airings on any channel in the guide.
    await client.query(`
      CREATE TABLE IF NOT EXISTS live_tv_shows (
        "userId"    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        "titleKey"  TEXT NOT NULL,
        title       TEXT NOT NULL,
        "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY ("userId", "titleKey")
      )
    `);
    // Brand Kit fonts read from a website (docs/brand-from-url.md): the converted font FILE, one heading and one body font per person.
    // The kit's other fields stay in settings.graphics_brand_kit (JSON); a font is up to a few hundred KB, so it lives here.
    await client.query(`
      CREATE TABLE IF NOT EXISTS graphics_brand_fonts (
        id             SERIAL PRIMARY KEY,
        "userId"       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        role           TEXT NOT NULL CHECK (role IN ('heading', 'body')),
        family         TEXT NOT NULL,
        weight         INTEGER NOT NULL,
        "renderFamily" TEXT NOT NULL,
        ext            TEXT NOT NULL CHECK (ext IN ('ttf', 'otf')),
        bytes          INTEGER NOT NULL,
        sha256         TEXT NOT NULL,
        source         TEXT,
        "sourceUrl"    TEXT,
        data           BYTEA NOT NULL,
        "createdAt"    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        "updatedAt"    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE ("userId", role)
      )
    `);
    // ── Topic Research (docs/topic-research.md): saved topics, one row per search run, the articles found (one per normalised URL per person) and
    // which run saw which article. Briefs and source weights arrive in later milestones. Site profile + feed list live in `settings`.
    await client.query(`
      CREATE TABLE IF NOT EXISTS topic_research_topics (
        id             SERIAL PRIMARY KEY,
        "userId"       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        keyword        TEXT NOT NULL,
        region         TEXT NOT NULL DEFAULT 'AU',
        language       TEXT NOT NULL DEFAULT 'en',
        "onWatchlist"  BOOLEAN NOT NULL DEFAULT FALSE,
        "refreshHours" INTEGER NOT NULL DEFAULT 24,
        "createdAt"    TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await client.query(`CREATE UNIQUE INDEX IF NOT EXISTS idx_topic_research_topics_user_kw ON topic_research_topics ("userId", lower(keyword))`);
    await client.query(`
      CREATE TABLE IF NOT EXISTS topic_research_runs (
        id                SERIAL PRIMARY KEY,
        "userId"          INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        "topicId"         INTEGER NOT NULL REFERENCES topic_research_topics(id) ON DELETE CASCADE,
        "startedAt"       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        "finishedAt"      TIMESTAMPTZ,
        "weightsJson"     JSONB,
        status            TEXT NOT NULL DEFAULT 'running',
        "errorsJson"      JSONB NOT NULL DEFAULT '[]'::jsonb,
        "apiCostEstimate" NUMERIC(10,4) NOT NULL DEFAULT 0
      )
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_topic_research_runs_topic ON topic_research_runs ("topicId", "startedAt" DESC)`);
    // M2: how each source went in a run ([{ id, label, count, cached, answered, costUsd, ms }]) and the search lists a results provider gives back
    // ({ peopleAlsoAsk, relatedSearches }); and the 24 hour saved answers of the news/search sources, per person
    await client.query(`ALTER TABLE topic_research_runs ADD COLUMN IF NOT EXISTS "sourcesJson" JSONB`);
    await client.query(`ALTER TABLE topic_research_runs ADD COLUMN IF NOT EXISTS "extrasJson" JSONB`);
    // M7: the phrasings a search really asked (the topic's own words, then any extra ones the person ticked), and the extra ones saved on a topic
    await client.query(`ALTER TABLE topic_research_runs ADD COLUMN IF NOT EXISTS "queriesJson" JSONB`);
    await client.query(`ALTER TABLE topic_research_topics ADD COLUMN IF NOT EXISTS "extraQueries" JSONB`);
    // M3: how a run was ranked (the weights really used, what was left out) and how lively the topic was; whether each article's page was read;
    // the score breakdown per article; and the owner's own weight for each outlet
    await client.query(`ALTER TABLE topic_research_runs ADD COLUMN IF NOT EXISTS "heatJson" JSONB`);
    // M4: research briefs. "contentJson" is the validated brief, "overlapJson" the copied-wording warnings, "selectedArticleIds" the articles it was
    // written from (kept as ids: the article rows can outlive a run and carry the stored text the overlap check read)
    await client.query(`
      CREATE TABLE IF NOT EXISTS topic_research_briefs (
        id                   SERIAL PRIMARY KEY,
        "userId"             INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        "runId"              INTEGER NOT NULL REFERENCES topic_research_runs(id) ON DELETE CASCADE,
        "selectedArticleIds" JSONB NOT NULL DEFAULT '[]'::jsonb,
        angle                TEXT NOT NULL DEFAULT '',
        "contentJson"        JSONB NOT NULL,
        "overlapJson"        JSONB NOT NULL DEFAULT '[]'::jsonb,
        model                TEXT NOT NULL DEFAULT '',
        "costUsd"            NUMERIC(10,4) NOT NULL DEFAULT 0,
        "inputTokens"        INTEGER NOT NULL DEFAULT 0,
        "outputTokens"       INTEGER NOT NULL DEFAULT 0,
        "createdAt"          TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_topic_research_briefs_run ON topic_research_briefs ("runId", "createdAt" DESC)`);
    // M6: a first draft written from one brief (never from the article text). "contentJson" is the validated draft (title, sections of paragraphs,
    // each a sourced fact, a framing line or a gap marker), "overlapJson" the copied-wording warnings, "lengthChoice" short|medium|long.
    await client.query(`
      CREATE TABLE IF NOT EXISTS topic_research_drafts (
        id             SERIAL PRIMARY KEY,
        "userId"       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        "briefId"      INTEGER NOT NULL REFERENCES topic_research_briefs(id) ON DELETE CASCADE,
        "lengthChoice" TEXT NOT NULL DEFAULT 'medium',
        steer          TEXT NOT NULL DEFAULT '',
        "contentJson"  JSONB NOT NULL,
        "overlapJson"  JSONB NOT NULL DEFAULT '[]'::jsonb,
        model          TEXT NOT NULL DEFAULT '',
        "costUsd"      NUMERIC(10,4) NOT NULL DEFAULT 0,
        "inputTokens"  INTEGER NOT NULL DEFAULT 0,
        "outputTokens" INTEGER NOT NULL DEFAULT 0,
        "createdAt"    TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_topic_research_drafts_brief ON topic_research_drafts ("briefId", "createdAt" DESC)`);
    // M8: the exact prompt sent to the model for a brief or a draft ({ model, system, user, retry }); cleared with the page text after 30 days
    await client.query(`ALTER TABLE topic_research_briefs ADD COLUMN IF NOT EXISTS "promptJson" JSONB`);
    await client.query(`ALTER TABLE topic_research_drafts ADD COLUMN IF NOT EXISTS "promptJson" JSONB`);
    // M11: a second model's verdict on how to structure the essay, one row per request (5 kept per draft); gone with its draft
    await client.query(`
      CREATE TABLE IF NOT EXISTS topic_research_reviews (
        id             SERIAL PRIMARY KEY,
        "userId"       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        "draftId"      INTEGER NOT NULL REFERENCES topic_research_drafts(id) ON DELETE CASCADE,
        "contentJson"  JSONB NOT NULL,
        model          TEXT,
        "costUsd"      NUMERIC(10,6) NOT NULL DEFAULT 0,
        "inputTokens"  INTEGER,
        "outputTokens" INTEGER,
        "promptJson"   JSONB,
        "createdAt"    TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_topic_research_reviews_draft ON topic_research_reviews ("draftId", "createdAt" DESC)`);
    // SERP Tracker stage 1 (docs/serp-tracker.md): one tracked site per person, the daily runs, and every paid API call's cost.
    // Later stages add serp_tasks / serp_snapshots / gsc_* etc. beside these; nothing here needs to change for them.
    await client.query(`
      CREATE TABLE IF NOT EXISTS serp_sites (
        id            SERIAL PRIMARY KEY,
        "userId"      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        "profileJson" JSONB NOT NULL,
        "createdAt"   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        "updatedAt"   TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    // stage 1 allowed one site per person (unique index); several sites per person (one per client) are allowed now, so the unique index goes
    await client.query(`DROP INDEX IF EXISTS idx_serp_sites_user`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_serp_sites_user_all ON serp_sites ("userId")`);
    // Keywords tab: the Search Console property a site reads from, and the kept history (docs/serp-tracker.md, "Keywords"). History is keyed by the
    // property (not the site row) so deleting and re-adding a site does not lose it; it is never trimmed (the owner chose to keep all of it).
    await client.query(`ALTER TABLE serp_sites ADD COLUMN IF NOT EXISTS "gscSiteUrl" TEXT`);
    await client.query(`
      CREATE TABLE IF NOT EXISTS gsc_daily (
        "userId"    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        "siteUrl"   TEXT NOT NULL,
        day         DATE NOT NULL,
        query       TEXT NOT NULL,
        clicks      INTEGER NOT NULL DEFAULT 0,
        impressions INTEGER NOT NULL DEFAULT 0,
        position    REAL,
        PRIMARY KEY ("userId", "siteUrl", day, query)
      )
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_gsc_daily_query ON gsc_daily ("userId", "siteUrl", query, day)`);
    await client.query(`
      CREATE TABLE IF NOT EXISTS gsc_sync_state (
        "userId"       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        "siteUrl"      TEXT NOT NULL,
        status         TEXT NOT NULL DEFAULT 'idle',
        "backfilledTo" DATE,
        "newestDay"    DATE,
        "totalRows"    INTEGER NOT NULL DEFAULT 0,
        "startedAt"    TIMESTAMPTZ,
        "finishedAt"   TIMESTAMPTZ,
        "lastError"    TEXT,
        PRIMARY KEY ("userId", "siteUrl")
      )
    `);
    // Daily tracking (docs/serp-tracker.md, "Daily tracking"): one row per site, day, keyword and device, from DataForSEO's standard queue. A keyword that
    // misses the site is read again (reads.js), so the row keeps every read ("readsJson") and the best position wins. Off by default for every site.
    await client.query(`
      CREATE TABLE IF NOT EXISTS serp_rankings (
        id             SERIAL PRIMARY KEY,
        "userId"       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        "siteId"       INTEGER NOT NULL REFERENCES serp_sites(id) ON DELETE CASCADE,
        "runDate"      DATE NOT NULL,
        keyword        TEXT NOT NULL,
        device         TEXT NOT NULL,
        status         TEXT NOT NULL CHECK (status IN ('found', 'not_found', 'failed')),
        position       INTEGER,
        url            TEXT,
        depth          INTEGER NOT NULL,
        "readsJson"    JSONB NOT NULL DEFAULT '[]',
        "organicCount" INTEGER,
        "costUsd"      NUMERIC(10,5) NOT NULL DEFAULT 0,
        error          TEXT,
        "createdAt"    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE ("siteId", "runDate", keyword, device)
      )
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_serp_rankings_series ON serp_rankings ("siteId", keyword, device, "runDate" DESC)`);
    await client.query(`
      CREATE TABLE IF NOT EXISTS serp_runs (
        id             SERIAL PRIMARY KEY,
        "userId"       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        "siteId"       INTEGER NOT NULL REFERENCES serp_sites(id) ON DELETE CASCADE,
        "startedAt"    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        "finishedAt"   TIMESTAMPTZ,
        "runDate"      DATE NOT NULL,
        status         TEXT NOT NULL DEFAULT 'running',
        trigger        TEXT NOT NULL DEFAULT 'cron',
        "balanceUsd"   NUMERIC(12,4),
        "totalCostUsd" NUMERIC(12,6) NOT NULL DEFAULT 0,
        "stepsJson"    JSONB NOT NULL DEFAULT '[]'::jsonb,
        "errorsJson"   JSONB NOT NULL DEFAULT '[]'::jsonb
      )
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_serp_runs_site ON serp_runs ("siteId", "startedAt" DESC)`);
    await client.query(`
      CREATE TABLE IF NOT EXISTS serp_api_costs (
        id          SERIAL PRIMARY KEY,
        "userId"    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        "siteId"    INTEGER REFERENCES serp_sites(id) ON DELETE SET NULL,
        "runId"     INTEGER REFERENCES serp_runs(id) ON DELETE SET NULL,
        "costDate"  DATE NOT NULL,
        endpoint    TEXT NOT NULL,
        "costUsd"   NUMERIC(12,6) NOT NULL DEFAULT 0,
        "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_serp_api_costs_date ON serp_api_costs ("costDate")`);
    // SERP Tracker Lookup: one saved ad-hoc search per row (the latest 50 per person are kept). "rawGz" is DataForSEO's answer gzipped; the
    // daily clean-up empties it after 90 days (the parsed "summaryJson" stays). Deleting goes through the shared recycle bin (type serp-lookup).
    await client.query(`
      CREATE TABLE IF NOT EXISTS serp_lookups (
        id             SERIAL PRIMARY KEY,
        "userId"       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        "siteId"       INTEGER REFERENCES serp_sites(id) ON DELETE SET NULL,
        keyword        TEXT NOT NULL,
        "locationName" TEXT NOT NULL,
        "languageCode" TEXT NOT NULL,
        device         TEXT NOT NULL,
        depth          INTEGER NOT NULL,
        domain         TEXT,
        "costUsd"      NUMERIC(12,6) NOT NULL DEFAULT 0,
        "summaryJson"  JSONB NOT NULL,
        "rawGz"        BYTEA,
        "createdAt"    TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_serp_lookups_user ON serp_lookups ("userId", "createdAt" DESC)`);
    await client.query(`
      CREATE TABLE IF NOT EXISTS topic_research_source_weights (
        "userId" INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        domain   TEXT NOT NULL,
        weight   REAL NOT NULL,
        note     TEXT NOT NULL DEFAULT '',
        PRIMARY KEY ("userId", domain)
      )
    `);
    await client.query(`
      CREATE TABLE IF NOT EXISTS topic_research_cache (
        "userId"    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        key         TEXT NOT NULL,
        payload     JSONB NOT NULL,
        "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY ("userId", key)
      )
    `);
    await client.query(`
      CREATE TABLE IF NOT EXISTS topic_research_articles (
        id              SERIAL PRIMARY KEY,
        "userId"        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        url             TEXT NOT NULL,
        title           TEXT NOT NULL,
        domain          TEXT NOT NULL,
        "publishedAt"   TIMESTAMPTZ,
        snippet         TEXT,
        "extractedText" TEXT,
        "wordCount"     INTEGER,
        "fetchedAt"     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE ("userId", url)
      )
    `);
    await client.query(`
      CREATE TABLE IF NOT EXISTS topic_research_run_articles (
        id            SERIAL PRIMARY KEY,
        "runId"       INTEGER NOT NULL REFERENCES topic_research_runs(id) ON DELETE CASCADE,
        "articleId"   INTEGER NOT NULL REFERENCES topic_research_articles(id) ON DELETE CASCADE,
        "clusterId"   INTEGER,
        "signalsJson" JSONB NOT NULL DEFAULT '{}'::jsonb,
        score         REAL,
        "isOriginal"  BOOLEAN NOT NULL DEFAULT FALSE,
        "serpRank"    INTEGER,
        UNIQUE ("runId", "articleId")
      )
    `);
    // M3 columns on the two tables above (must come after their CREATE: a fresh database has neither table until here)
    await client.query(`ALTER TABLE topic_research_articles ADD COLUMN IF NOT EXISTS "extractStatus" TEXT`);
    await client.query(`ALTER TABLE topic_research_articles ADD COLUMN IF NOT EXISTS "extractedAt" TIMESTAMPTZ`);
    // M7: 'product' | 'listing' | 'article' (pageKind.js); null until known (a shop address is known at once, the rest when the page is read)
    await client.query(`ALTER TABLE topic_research_articles ADD COLUMN IF NOT EXISTS "pageKind" TEXT`);
    await client.query(`ALTER TABLE topic_research_run_articles ADD COLUMN IF NOT EXISTS "breakdownJson" JSONB`);
    // ── Fitness Planner (Stage 1 tables; later stages add weeks/sessions/logs/library/reminders: docs/fitness-planner.md) ──
    // health_* tables are the shared profile + weight series the future diet app also reads/writes.
    await client.query(`
      CREATE TABLE IF NOT EXISTS health_profiles (
        id          SERIAL PRIMARY KEY,
        "userId"    INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
        dob         DATE,
        sex         TEXT,
        "heightCm"  NUMERIC(5,1),
        "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await client.query(`
      CREATE TABLE IF NOT EXISTS health_weight_log (
        id           SERIAL PRIMARY KEY,
        "userId"     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        "weightKg"   NUMERIC(5,1) NOT NULL,
        "measuredOn" DATE NOT NULL,
        source       TEXT NOT NULL DEFAULT 'fitness',
        note         TEXT,
        "createdAt"  TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_health_weight_user_date ON health_weight_log ("userId", "measuredOn" DESC, id DESC)`);
    await client.query(`
      CREATE TABLE IF NOT EXISTS fitness_profiles (
        id                SERIAL PRIMARY KEY,
        "userId"          INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
        equipment         JSONB NOT NULL DEFAULT '[]',
        smoking           TEXT,
        alcohol           TEXT,
        "dietQuality"     INTEGER,
        "timeFlexibility" JSONB NOT NULL DEFAULT '{}',
        "workAround"      TEXT,
        "otherNotes"      TEXT,
        "templateBand"    TEXT,
        "easeRequested"   BOOLEAN NOT NULL DEFAULT FALSE,
        "onboardedAt"     TIMESTAMPTZ,
        "createdAt"       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        "updatedAt"       TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await client.query(`ALTER TABLE fitness_profiles ADD COLUMN IF NOT EXISTS "currentWeeklyMinutes" INTEGER`);
    // Stage 2: library mirror (file server/seeds/fitnessExercises.v1.json is the source), generated weeks, sessions, exercises.
    // Session status: planned | moved | done | partial | swapped | skipped | rest. 'rest' (intentional rest, incl. rest budget) is stored
    // apart from 'skipped' so charts can show planned versus done honestly. Weeks start on Monday; day 0 = Monday.
    await client.query(`
      CREATE TABLE IF NOT EXISTS fitness_exercises (
        slug             TEXT PRIMARY KEY,
        name             TEXT NOT NULL,
        pattern          TEXT NOT NULL,
        domains          JSONB NOT NULL,
        data             JSONB NOT NULL,
        "libraryVersion" TEXT NOT NULL,
        "updatedAt"      TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await client.query(`
      CREATE TABLE IF NOT EXISTS fitness_weeks (
        id             SERIAL PRIMARY KEY,
        "userId"       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        "goalId"       INTEGER,
        "weekStart"    DATE NOT NULL,
        "blockIndex"   INTEGER NOT NULL,
        "blockWeek"    INTEGER NOT NULL,
        phase          JSONB NOT NULL DEFAULT '{}',
        "isDeload"     BOOLEAN NOT NULL DEFAULT FALSE,
        eased          BOOLEAN NOT NULL DEFAULT FALSE,
        targets        JSONB NOT NULL,
        "restBudget"   INTEGER NOT NULL DEFAULT 1,
        "restDays"     JSONB NOT NULL DEFAULT '[]',
        "weekNote"     TEXT,
        notes          JSONB NOT NULL DEFAULT '[]',
        "generatedBy"  TEXT,
        model          TEXT,
        generation     INTEGER NOT NULL DEFAULT 0,
        "createdAt"    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        "updatedAt"    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE ("userId", "weekStart")
      )
    `);
    await client.query(`
      CREATE TABLE IF NOT EXISTS fitness_planned_sessions (
        id               SERIAL PRIMARY KEY,
        "weekId"         INTEGER NOT NULL REFERENCES fitness_weeks(id) ON DELETE CASCADE,
        "userId"         INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        "sessionKey"     TEXT NOT NULL,
        day              INTEGER NOT NULL,
        slot             TEXT NOT NULL,
        kind             TEXT NOT NULL,
        "kindIndex"      INTEGER NOT NULL DEFAULT 0,
        title            TEXT NOT NULL,
        components       JSONB NOT NULL,
        "plannedMinutes" INTEGER NOT NULL,
        "warmupMin"      INTEGER NOT NULL DEFAULT 5,
        "cooldownMin"    INTEGER NOT NULL DEFAULT 5,
        outdoor          BOOLEAN NOT NULL DEFAULT FALSE,
        status           TEXT NOT NULL DEFAULT 'planned',
        "movedFrom"      JSONB,
        "createdAt"      TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_fitness_sessions_week ON fitness_planned_sessions ("weekId", day)`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_fitness_sessions_user ON fitness_planned_sessions ("userId")`);
    await client.query(`
      CREATE TABLE IF NOT EXISTS fitness_planned_exercises (
        id             SERIAL PRIMARY KEY,
        "sessionId"    INTEGER NOT NULL REFERENCES fitness_planned_sessions(id) ON DELETE CASCADE,
        "userId"       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        block          TEXT NOT NULL,
        position       INTEGER NOT NULL,
        slug           TEXT NOT NULL,
        pattern        TEXT NOT NULL,
        nth            INTEGER,
        prescription   TEXT
      )
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_fitness_pex_session ON fitness_planned_exercises ("sessionId", position)`);
    // Stage 3: logging. A log is what actually happened. plannedSessionId is NULL for "something else I did" (an extra).
    // Sessions never logged have no row at all ("not logged"); nothing treats them as skipped.
    await client.query(`
      CREATE TABLE IF NOT EXISTS fitness_session_logs (
        id                 SERIAL PRIMARY KEY,
        "userId"           INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        "plannedSessionId" INTEGER REFERENCES fitness_planned_sessions(id) ON DELETE CASCADE,
        "loggedOn"         DATE NOT NULL,
        status             TEXT NOT NULL,
        title              TEXT,
        activity           TEXT,
        domain             TEXT,
        "plannedMinutes"   INTEGER,
        "actualMinutes"    INTEGER,
        effort             INTEGER,
        note               TEXT,
        safety             JSONB,
        "createdAt"        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        "updatedAt"        TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await client.query(`CREATE UNIQUE INDEX IF NOT EXISTS uq_fitness_log_planned ON fitness_session_logs ("plannedSessionId") WHERE "plannedSessionId" IS NOT NULL`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_fitness_logs_user_date ON fitness_session_logs ("userId", "loggedOn" DESC, id DESC)`);
    await client.query(`
      CREATE TABLE IF NOT EXISTS fitness_exercise_logs (
        id             SERIAL PRIMARY KEY,
        "sessionLogId" INTEGER NOT NULL REFERENCES fitness_session_logs(id) ON DELETE CASCADE,
        "userId"       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        slug           TEXT NOT NULL,
        block          TEXT NOT NULL DEFAULT 'main',
        position       INTEGER NOT NULL,
        sets           INTEGER,
        reps           INTEGER,
        "weightKg"     NUMERIC(6,1),
        "distanceKm"   NUMERIC(7,2),
        seconds        INTEGER
      )
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_fitness_exlogs_user_slug ON fitness_exercise_logs ("userId", slug, id DESC)`);
    await client.query(`ALTER TABLE fitness_profiles ADD COLUMN IF NOT EXISTS prefs JSONB NOT NULL DEFAULT '{}'`);
    // Stage 3 step 2: the one week the person asked to keep gentle; tips stored on the log; the weekly reflection.
    await client.query(`ALTER TABLE fitness_profiles ADD COLUMN IF NOT EXISTS "easeWeek" DATE`);
    await client.query(`ALTER TABLE fitness_session_logs ADD COLUMN IF NOT EXISTS tips JSONB`);
    await client.query(`ALTER TABLE fitness_weeks ADD COLUMN IF NOT EXISTS reflection TEXT`);
    await client.query(`ALTER TABLE fitness_weeks ADD COLUMN IF NOT EXISTS "reflectionHash" TEXT`);
    // Stage 3 step 3: what the plan decided from how things went, the dumbbell weights a person owns, and why a tip is plain.
    await client.query(`ALTER TABLE fitness_weeks ADD COLUMN IF NOT EXISTS adaptation JSONB`);
    // Stage 5: reminder settings + state per person (no new table), and the link from a session to its Task in the /tasks module.
    await client.query(`ALTER TABLE fitness_profiles ADD COLUMN IF NOT EXISTS reminders JSONB NOT NULL DEFAULT '{}'`);
    await client.query(`ALTER TABLE fitness_planned_sessions ADD COLUMN IF NOT EXISTS "taskSynced" BOOLEAN NOT NULL DEFAULT FALSE`);
    await client.query(`ALTER TABLE tasks ADD COLUMN IF NOT EXISTS "fitnessSessionId" INTEGER REFERENCES fitness_planned_sessions(id) ON DELETE CASCADE`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_tasks_fitness_session ON tasks ("fitnessSessionId") WHERE "fitnessSessionId" IS NOT NULL`);
    // this week's Fitness progress as a goal in /goals: which objective and key results are Fitness's own
    await client.query(`ALTER TABLE objectives ADD COLUMN IF NOT EXISTS source TEXT`);
    await client.query(`ALTER TABLE key_results ADD COLUMN IF NOT EXISTS source TEXT`);
    await client.query(`ALTER TABLE fitness_profiles ADD COLUMN IF NOT EXISTS "dumbbellKg" JSONB NOT NULL DEFAULT '[]'`);
    await client.query(`ALTER TABLE fitness_session_logs ADD COLUMN IF NOT EXISTS "tipsSource" TEXT`);
    await client.query(`ALTER TABLE fitness_session_logs ADD COLUMN IF NOT EXISTS "tipsNote" TEXT`);
    // "Not for me": exercises a person has hidden; the week generator never picks them.
    await client.query(`
      CREATE TABLE IF NOT EXISTS fitness_hidden_exercises (
        "userId"    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        slug        TEXT NOT NULL,
        "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY ("userId", slug)
      )
    `);
    await client.query(`
      CREATE TABLE IF NOT EXISTS fitness_ratings (
        id               SERIAL PRIMARY KEY,
        "userId"         INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        kind             TEXT NOT NULL DEFAULT 'onboarding',
        scores           JSONB NOT NULL,
        "previousScores" JSONB,
        "previousLabel"  TEXT,
        note             TEXT,
        "ratedAt"        TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_fitness_ratings_user ON fitness_ratings ("userId", "ratedAt" DESC, id DESC)`);
    await client.query(`
      CREATE TABLE IF NOT EXISTS fitness_goals (
        id             SERIAL PRIMARY KEY,
        "userId"       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        ambition       INTEGER NOT NULL,
        status         TEXT NOT NULL DEFAULT 'active',
        "horizonYears" INTEGER NOT NULL DEFAULT 5,
        "startsOn"     DATE NOT NULL,
        milestones     JSONB NOT NULL,
        summary        JSONB NOT NULL DEFAULT '{}',
        source         TEXT,
        "createdAt"    TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_fitness_goals_user ON fitness_goals ("userId", status, id DESC)`);
    await client.query(`
      CREATE TABLE IF NOT EXISTS fitness_ai_cache (
        id          SERIAL PRIMARY KEY,
        "userId"    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        kind        TEXT NOT NULL,
        "inputHash" TEXT NOT NULL,
        output      JSONB NOT NULL,
        model       TEXT,
        "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE ("userId", kind, "inputHash")
      )
    `);
    // PC Health agent (admin only): the helper token (stored as a hash) and the queue + reports of scans of the admin's own PC.
    await client.query(`
      CREATE TABLE IF NOT EXISTS pc_health_helpers (
        "userId"     INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        "tokenHash"  TEXT NOT NULL,
        hostname     TEXT,
        "createdAt"  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        "lastSeenAt" TIMESTAMPTZ
      )
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_pc_health_helpers_token ON pc_health_helpers ("tokenHash")`);
    await client.query(`
      CREATE TABLE IF NOT EXISTS pc_health_scans (
        id            SERIAL PRIMARY KEY,
        "userId"      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        status        TEXT NOT NULL DEFAULT 'queued',
        options       JSONB NOT NULL DEFAULT '{}',
        report        JSONB,
        findings      JSONB,
        summary       JSONB,
        error         TEXT,
        "requestedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        "startedAt"   TIMESTAMPTZ,
        "finishedAt"  TIMESTAMPTZ
      )
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_pc_health_scans_user ON pc_health_scans ("userId", id DESC)`);
    // Burner Mail: throw-away sign-up addresses on the owner's domain + the emails that reach them (plain text, codes, link addresses; never HTML).
    await client.query(`
      CREATE TABLE IF NOT EXISTS burner_addresses (
        id              SERIAL PRIMARY KEY,
        "userId"        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        address         TEXT NOT NULL UNIQUE,
        label           TEXT,
        "createdAt"     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        "expiresAt"     TIMESTAMPTZ NOT NULL,
        "lastMessageAt" TIMESTAMPTZ
      )
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_burner_addresses_user ON burner_addresses ("userId", "createdAt" DESC)`);
    // a saved burn (B-12) never expires and is never purged; it stays until deleted
    await client.query(`ALTER TABLE burner_addresses ADD COLUMN IF NOT EXISTS "savedAt" TIMESTAMPTZ`);
    // tombstone: a deleted burn keeps its row (address, label, dates) with its emails removed, so UNIQUE(address) means it is never reissued
    await client.query(`ALTER TABLE burner_addresses ADD COLUMN IF NOT EXISTS "deletedAt" TIMESTAMPTZ`);
    await client.query(`
      CREATE TABLE IF NOT EXISTS burner_messages (
        id           SERIAL PRIMARY KEY,
        "addressId"  INTEGER NOT NULL REFERENCES burner_addresses(id) ON DELETE CASCADE,
        "userId"     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        "fromAddr"   TEXT,
        subject      TEXT,
        "bodyText"   TEXT,
        codes        JSONB NOT NULL DEFAULT '[]',
        links        JSONB NOT NULL DEFAULT '[]',
        "messageId"  TEXT,
        "receivedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_burner_messages_address ON burner_messages ("addressId", id DESC)`);
    await client.query(`CREATE UNIQUE INDEX IF NOT EXISTS idx_burner_messages_dedupe ON burner_messages ("addressId", "messageId") WHERE "messageId" IS NOT NULL`);
    // Email Follow-Up (docs/email-follow-up-context.md): a commitments ledger built on cases a person opens by hand. Additive; nothing here
    // touches Gmail Intel, Invoice Review, the CRM or Tasks tables (a ledger row can optionally become a Task through the tasks table).
    await client.query(`
      CREATE TABLE IF NOT EXISTS ef_cases (
        id          SERIAL PRIMARY KEY,
        "userId"    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        title       TEXT NOT NULL,
        obligation  TEXT NOT NULL,
        kind        TEXT NOT NULL DEFAULT 'other',
        profile     TEXT NOT NULL DEFAULT 'soft' CHECK (profile IN ('soft','professional')),
        status      TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','active','closed','abandoned')),
        aliases     JSONB NOT NULL DEFAULT '[]',
        governing   JSONB NOT NULL DEFAULT '[]',
        ledger      JSONB NOT NULL DEFAULT '[]',
        -- "clientId" (REFERENCES clients) is added further down, after the clients table exists: naming it here broke a fresh database.
        "projectId" INTEGER REFERENCES projects(id) ON DELETE SET NULL,
        "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_ef_cases_user ON ef_cases ("userId", "updatedAt" DESC)`);
    // Who the case is with (changes draft wording) and when the person confirmed its mail may go to the AI. Cases that existed before this
    // were opened under the old fixed list of matters, so they count as confirmed on the day they were opened.
    await client.query(`ALTER TABLE ef_cases ADD COLUMN IF NOT EXISTS relationship TEXT NOT NULL DEFAULT 'professional' CHECK (relationship IN ('professional','service','personal'))`);
    await client.query(`ALTER TABLE ef_cases ADD COLUMN IF NOT EXISTS "aiConsentAt" TIMESTAMPTZ`);
    await client.query(`UPDATE ef_cases SET "aiConsentAt" = "createdAt" WHERE "aiConsentAt" IS NULL`);
    // Hide personal details (phone numbers, addresses, ID and bank numbers, other people's email addresses) before the AI reads the mail. On by default.
    await client.query(`ALTER TABLE ef_cases ADD COLUMN IF NOT EXISTS redact BOOLEAN NOT NULL DEFAULT TRUE`);
    await client.query(`
      CREATE TABLE IF NOT EXISTS ef_sources (
        id                SERIAL PRIMARY KEY,
        "caseId"          INTEGER NOT NULL REFERENCES ef_cases(id) ON DELETE CASCADE,
        "userId"          INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        kind              TEXT NOT NULL DEFAULT 'message',
        channel           TEXT NOT NULL DEFAULT 'inbound' CHECK (channel IN ('inbound','sent','note')),
        "externalId"      TEXT,
        "threadId"        TEXT,
        subject           TEXT,
        "fromAddr"        TEXT,
        "toAddr"          TEXT,
        "messageIdHeader" TEXT,
        "receivedAt"      TIMESTAMPTZ,
        "contentHash"     TEXT NOT NULL,
        text              TEXT NOT NULL DEFAULT '',
        attachments       JSONB NOT NULL DEFAULT '[]',
        "parseStatus"     TEXT NOT NULL DEFAULT 'parsed' CHECK ("parseStatus" IN ('parsed','reference_only','failed')),
        "parseReason"     TEXT,
        "extractedAt"     TIMESTAMPTZ,
        "createdAt"       TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await client.query(`CREATE UNIQUE INDEX IF NOT EXISTS idx_ef_sources_external ON ef_sources ("caseId","externalId") WHERE "externalId" IS NOT NULL`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_ef_sources_case ON ef_sources ("caseId", "receivedAt")`);
    // Attachments become their own sources (a document hangs off the message it came in): file name, type, size, how it was read.
    await client.query(`ALTER TABLE ef_sources ADD COLUMN IF NOT EXISTS "parentId" INTEGER REFERENCES ef_sources(id) ON DELETE CASCADE`);
    await client.query(`ALTER TABLE ef_sources ADD COLUMN IF NOT EXISTS filename TEXT`);
    await client.query(`ALTER TABLE ef_sources ADD COLUMN IF NOT EXISTS "mimeType" TEXT`);
    await client.query(`ALTER TABLE ef_sources ADD COLUMN IF NOT EXISTS "sizeBytes" INTEGER`);
    await client.query(`ALTER TABLE ef_sources ADD COLUMN IF NOT EXISTS parser TEXT`);
    await client.query(`ALTER TABLE ef_sources ADD COLUMN IF NOT EXISTS "attachmentsFetchedAt" TIMESTAMPTZ`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_ef_sources_parent ON ef_sources ("parentId")`);
    await client.query(`
      CREATE TABLE IF NOT EXISTS ef_drafts (
        id           SERIAL PRIMARY KEY,
        "caseId"     INTEGER NOT NULL REFERENCES ef_cases(id) ON DELETE CASCADE,
        "userId"     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        "rowId"      TEXT NOT NULL,
        version      INTEGER NOT NULL DEFAULT 1,
        "previousId" INTEGER,
        content      JSONB NOT NULL,
        hash         TEXT NOT NULL,
        verdict      JSONB NOT NULL,
        status       TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','declined','replaced')),
        "createdAt"  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        "updatedAt"  TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_ef_drafts_case ON ef_drafts ("caseId", status)`);
    // Append-only: one record per decision, never updated (case model section 9).
    await client.query(`
      CREATE TABLE IF NOT EXISTS ef_approvals (
        id                 SERIAL PRIMARY KEY,
        "draftId"          INTEGER NOT NULL REFERENCES ef_drafts(id) ON DELETE CASCADE,
        version            INTEGER NOT NULL,
        hash               TEXT NOT NULL,
        decision           TEXT NOT NULL CHECK (decision IN ('approved','declined')),
        "userId"           INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        "acceptedWarnings" JSONB NOT NULL DEFAULT '[]',
        "createdAt"        TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await client.query(`
      CREATE TABLE IF NOT EXISTS ef_sent_sweeps (
        id          SERIAL PRIMARY KEY,
        "caseId"    INTEGER NOT NULL REFERENCES ef_cases(id) ON DELETE CASCADE,
        "userId"    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        "fromAt"    TIMESTAMPTZ NOT NULL,
        "toAt"      TIMESTAMPTZ NOT NULL,
        completed   BOOLEAN NOT NULL DEFAULT FALSE,
        found       INTEGER NOT NULL DEFAULT 0,
        error       TEXT,
        "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_ef_sweeps_case ON ef_sent_sweeps ("caseId", id DESC)`);
    // The questions asked on a case's Summary and Ask tab, with the answer as it was shown and the list of emails its [S#] numbers pointed at then
    // (so a saved answer still reads correctly after the case changes). Deleted with the case, and kept in its recycle-bin copy.
    await client.query(`
      CREATE TABLE IF NOT EXISTS ef_questions (
        id          SERIAL PRIMARY KEY,
        "caseId"    INTEGER NOT NULL REFERENCES ef_cases(id) ON DELETE CASCADE,
        "userId"    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        question    TEXT NOT NULL,
        answer      JSONB NOT NULL,
        sources     JSONB NOT NULL DEFAULT '[]',
        cut         JSONB NOT NULL DEFAULT '[]',
        "leftOut"   JSONB NOT NULL DEFAULT '[]',
        model       TEXT,
        "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_ef_questions_case ON ef_questions ("caseId", id)`);
    // The note made from a case ("Create note" on the case): its id. No foreign key on purpose, like notes.client_id: a deleted note simply stops being
    // found (and comes back if the note is restored from the recycle bin); the route checks the note is the person's own.
    await client.query(`ALTER TABLE ef_cases ADD COLUMN IF NOT EXISTS "noteId" INTEGER`);
    // Each summary made on the Summary and Ask tab, as it was shown, with the list of emails its [S#] numbers meant then. The newest is shown when
    // the case is opened; older ones stay to look back at (20 kept per case).
    await client.query(`
      CREATE TABLE IF NOT EXISTS ef_summaries (
        id          SERIAL PRIMARY KEY,
        "caseId"    INTEGER NOT NULL REFERENCES ef_cases(id) ON DELETE CASCADE,
        "userId"    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        summary     JSONB NOT NULL,
        sources     JSONB NOT NULL DEFAULT '[]',
        cut         JSONB NOT NULL DEFAULT '[]',
        "leftOut"   JSONB NOT NULL DEFAULT '[]',
        "itemCount" INTEGER NOT NULL DEFAULT 0,
        model       TEXT,
        "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_ef_summaries_case ON ef_summaries ("caseId", id DESC)`);
    // Closing a case (finished, off the list) and setting a thread aside (kept so citations still resolve, but no longer read).
    await client.query(`ALTER TABLE ef_cases ADD COLUMN IF NOT EXISTS "closedAt" TIMESTAMPTZ`);
    await client.query(`ALTER TABLE ef_cases ADD COLUMN IF NOT EXISTS "closeReason" TEXT`);
    await client.query(`ALTER TABLE ef_sources ADD COLUMN IF NOT EXISTS "setAsideAt" TIMESTAMPTZ`);
    // A Sent check can take several presses on a busy case: where it has got to (Gmail page position), how many messages seen, the search used, and
    // which addresses it covered (a later check can then add only the new tail, but only for the same addresses).
    await client.query(`ALTER TABLE ef_sent_sweeps ADD COLUMN IF NOT EXISTS "nextPageToken" TEXT`);
    await client.query(`ALTER TABLE ef_sent_sweeps ADD COLUMN IF NOT EXISTS scanned INTEGER NOT NULL DEFAULT 0`);
    await client.query(`ALTER TABLE ef_sent_sweeps ADD COLUMN IF NOT EXISTS q TEXT`);
    await client.query(`ALTER TABLE ef_sent_sweeps ADD COLUMN IF NOT EXISTS "aliasKey" TEXT`);
    await client.query(`ALTER TABLE ef_sent_sweeps ADD COLUMN IF NOT EXISTS "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()`);
    // Safe clean-up (the only thing PC Health can change): whether the helper was started with -AllowCleanup, and each request + result.
    await client.query(`ALTER TABLE pc_health_helpers ADD COLUMN IF NOT EXISTS "canClean" BOOLEAN NOT NULL DEFAULT FALSE`);
    await client.query(`
      CREATE TABLE IF NOT EXISTS pc_health_cleanups (
        id            SERIAL PRIMARY KEY,
        "userId"      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        status        TEXT NOT NULL DEFAULT 'queued',
        items         JSONB NOT NULL DEFAULT '[]',
        results       JSONB,
        error         TEXT,
        "requestedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        "startedAt"   TIMESTAMPTZ,
        "finishedAt"  TIMESTAMPTZ
      )
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_pc_health_cleanups_user ON pc_health_cleanups ("userId", id DESC)`);
    // Tracing pictures are stored apart from the garden design (a garden references one by underlay.imageId = 'srv-<id>')
    await client.query(`
      CREATE TABLE IF NOT EXISTS garden_images (
        id          SERIAL PRIMARY KEY,
        "userId"    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        mime        TEXT NOT NULL,
        bytes       INTEGER NOT NULL,
        data        BYTEA NOT NULL,
        "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        "deletedAt" TIMESTAMPTZ
      )
    `);
    // soft delete: a picture no garden references is marked, restored if one references it again, purged after 30 days
    await client.query(`ALTER TABLE garden_images ADD COLUMN IF NOT EXISTS "deletedAt" TIMESTAMPTZ`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_garden_images_user ON garden_images ("userId")`);
    // Plant photos (open licences only), cached from iNaturalist / Wikimedia Commons / ALA. Shared by all users; each row keeps creator, licence and source.
    await client.query(`
      CREATE TABLE IF NOT EXISTS plant_images (
        id              SERIAL PRIMARY KEY,
        "plantId"       TEXT NOT NULL,
        source          TEXT NOT NULL,
        "sourceId"      TEXT NOT NULL,
        "sourceUrl"     TEXT NOT NULL,
        "imageUrl"      TEXT NOT NULL,
        "thumbUrl"      TEXT NOT NULL,
        creator         TEXT NOT NULL,
        "licenceCode"   TEXT NOT NULL,
        "licenceUrl"    TEXT,
        "displayOnly"   BOOLEAN NOT NULL DEFAULT FALSE,
        "nonCommercial" BOOLEAN NOT NULL DEFAULT FALSE,
        title           TEXT NOT NULL DEFAULT '',
        role            TEXT NOT NULL DEFAULT 'other',
        width           INTEGER,
        height          INTEGER,
        modified        BOOLEAN NOT NULL DEFAULT FALSE,
        hidden          BOOLEAN NOT NULL DEFAULT FALSE,
        "hiddenReason"  TEXT,
        "defaultFor"    TEXT,
        "fetchedAt"     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE ("plantId", source, "sourceId")
      )
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_plant_images_plant ON plant_images ("plantId")`);
    await client.query(`
      CREATE TABLE IF NOT EXISTS plant_image_lookups (
        "plantId"   TEXT PRIMARY KEY,
        status      TEXT NOT NULL,
        "fetchedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        "lastError" TEXT
      )
    `);
    // Cache of place lookups (Nominatim policy: results must be cached). Keyed by the normalised query text.
    await client.query(`
      CREATE TABLE IF NOT EXISTS geocode_cache (
        query       TEXT PRIMARY KEY,
        results     JSONB NOT NULL,
        "fetchedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);

    // ── Browser agent run archive ─────────────────────────────────────────────
    await client.query(`
      CREATE TABLE IF NOT EXISTS browser_agent_runs (
        id            SERIAL PRIMARY KEY,
        "userId"      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        instruction   TEXT NOT NULL,
        outcome       TEXT NOT NULL DEFAULT 'error',
        summary       TEXT,
        log           JSONB NOT NULL DEFAULT '[]',
        "startedAt"   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        "endedAt"     TIMESTAMPTZ
      )
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_browser_agent_runs_user
      ON browser_agent_runs ("userId", "startedAt" DESC)
    `);

    // ── Browser agent saved site logins ─────────────────────────────────────
    // Passwords encrypted at rest (server/utils/encryption.js, same as Gmail
    // OAuth tokens) — never returned to the client after creation.
    await client.query(`
      CREATE TABLE IF NOT EXISTS browser_agent_credentials (
        id            SERIAL PRIMARY KEY,
        "userId"      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        label         TEXT NOT NULL,
        domain        TEXT NOT NULL,
        username      TEXT NOT NULL,
        password      TEXT NOT NULL,
        pinned        BOOLEAN NOT NULL DEFAULT FALSE,
        "createdAt"   TIMESTAMPTZ DEFAULT NOW()
      )
    `);
    await client.query(`
      ALTER TABLE browser_agent_credentials ADD COLUMN IF NOT EXISTS pinned BOOLEAN NOT NULL DEFAULT FALSE
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_browser_agent_credentials_user
      ON browser_agent_credentials ("userId")
    `);

    // ── Graphics gallery ──────────────────────────────────────────────────────
    await client.query(`
      CREATE TABLE IF NOT EXISTS graphics_gallery (
        id            SERIAL PRIMARY KEY,
        "userId"      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        prompt        TEXT NOT NULL,
        "imageDataUrl" TEXT NOT NULL,
        model         TEXT,
        seed          TEXT,
        width         INTEGER,
        height        INTEGER,
        metadata      JSONB,
        "createdAt"   TIMESTAMPTZ DEFAULT NOW()
      )
    `);
    // Small preview shown in the gallery grid, so listing the gallery does not ship every full-size image.
    await client.query(`ALTER TABLE graphics_gallery ADD COLUMN IF NOT EXISTS "thumbDataUrl" TEXT`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_graphics_gallery_user ON graphics_gallery ("userId", "createdAt" DESC)`);

    // ── Video library (saved tool outputs) ────────────────────────────────────
    await client.query(`
      CREATE TABLE IF NOT EXISTS video_library (
        id            SERIAL PRIMARY KEY,
        "userId"      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        title         TEXT NOT NULL DEFAULT 'Untitled',
        tool          TEXT,
        "mediaType"   TEXT NOT NULL DEFAULT 'video' CHECK ("mediaType" IN ('video', 'image')),
        "filePath"    TEXT NOT NULL,
        "thumbPath"   TEXT,
        "fileSize"    INTEGER,
        "mimeType"    TEXT,
        transaction   JSONB,
        metadata      JSONB,
        "createdAt"   TIMESTAMPTZ DEFAULT NOW()
      )
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_video_library_user_created
        ON video_library ("userId", "createdAt" DESC)
    `);

    // ── Presentations (docs/presentations.md) ──────────────────────────────────
    // One row per saved deck. The whole slide model is the JSONB `data` column: preview and export read the same source.
    await client.query(`
      CREATE TABLE IF NOT EXISTS presentation_decks (
        id          SERIAL PRIMARY KEY,
        "userId"    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        title       TEXT NOT NULL DEFAULT 'Untitled presentation',
        "themeId"   TEXT NOT NULL DEFAULT 'paper',
        "sourceType" TEXT,
        data        JSONB NOT NULL,
        "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_presentation_decks_user ON presentation_decks ("userId", "updatedAt" DESC)`);
    // Every save keeps the previous canonical JSON, so My decks can roll back without a separate document store.
    await client.query(`
      CREATE TABLE IF NOT EXISTS presentation_versions (
        id          SERIAL PRIMARY KEY,
        "deckId"    INTEGER NOT NULL REFERENCES presentation_decks(id) ON DELETE CASCADE,
        "userId"    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        label       TEXT NOT NULL DEFAULT 'Saved version',
        data        JSONB NOT NULL,
        "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_presentation_versions_deck ON presentation_versions ("deckId", "createdAt" DESC)`);
    // Downloads are kept with the deck so an export link still works after the in-memory job has expired or the server restarted.
    await client.query(`
      CREATE TABLE IF NOT EXISTS presentation_exports (
        id          SERIAL PRIMARY KEY,
        "deckId"    INTEGER REFERENCES presentation_decks(id) ON DELETE CASCADE,
        "userId"    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        format      TEXT NOT NULL,
        "fileName"  TEXT NOT NULL,
        "mimeType"  TEXT NOT NULL,
        "filePath"  TEXT NOT NULL,
        bytes       BIGINT NOT NULL DEFAULT 0,
        "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_presentation_exports_user ON presentation_exports ("userId", "createdAt" DESC)`);
    // Custom themes only: the six built-ins live in code. An imported .pptx/.potx keeps colours and fonts, not masters.
    await client.query(`
      CREATE TABLE IF NOT EXISTS presentation_templates (
        id          SERIAL PRIMARY KEY,
        "userId"    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name        TEXT NOT NULL,
        theme       JSONB NOT NULL,
        source      TEXT NOT NULL DEFAULT 'saved',
        "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_presentation_templates_user ON presentation_templates ("userId", "updatedAt" DESC)`);

    await client.query(`
      CREATE TABLE IF NOT EXISTS recipes (
        id              SERIAL PRIMARY KEY,
        "userId"        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        title           TEXT NOT NULL DEFAULT 'Untitled',
        tags            TEXT[] NOT NULL DEFAULT '{}',
        source          TEXT,
        payload         JSONB NOT NULL DEFAULT '{}',
        "imageDataUrl"  TEXT,
        transaction     JSONB,
        "createdAt"     TIMESTAMPTZ DEFAULT NOW(),
        "updatedAt"     TIMESTAMPTZ DEFAULT NOW()
      )
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_recipes_user_updated
        ON recipes ("userId", "updatedAt" DESC)
    `);

    // Learned grocery-price corrections — workspace-shared: one person flagging
    // a bad match (wrong pack size, wrong keyword) helps every user's future
    // lookups, not just theirs. See docs/recipes.md "Correction glossary".
    await client.query(`
      CREATE TABLE IF NOT EXISTS recipe_grocery_corrections (
        id                SERIAL PRIMARY KEY,
        "userId"          INTEGER REFERENCES users(id) ON DELETE SET NULL,
        "ingredientTerm"  TEXT NOT NULL,
        store             TEXT,
        type              TEXT NOT NULL,
        value             JSONB NOT NULL,
        note              TEXT,
        "createdAt"       TIMESTAMPTZ DEFAULT NOW()
      )
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_recipe_grocery_corrections_term
        ON recipe_grocery_corrections ("ingredientTerm")
    `);

    // Meal plans — aggregate several saved recipes into one weekly shop.
    // See docs/recipes.md "Meal plans".
    await client.query(`
      CREATE TABLE IF NOT EXISTS recipe_meal_plans (
        id            SERIAL PRIMARY KEY,
        "userId"      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        title         TEXT NOT NULL DEFAULT 'Untitled plan',
        "createdAt"   TIMESTAMPTZ DEFAULT NOW(),
        "updatedAt"   TIMESTAMPTZ DEFAULT NOW()
      )
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_recipe_meal_plans_user_updated
        ON recipe_meal_plans ("userId", "updatedAt" DESC)
    `);
    await client.query(`
      CREATE TABLE IF NOT EXISTS recipe_meal_plan_items (
        id              SERIAL PRIMARY KEY,
        "planId"        INTEGER NOT NULL REFERENCES recipe_meal_plans(id) ON DELETE CASCADE,
        "recipeId"      INTEGER REFERENCES recipes(id) ON DELETE SET NULL,
        title           TEXT NOT NULL DEFAULT 'Untitled',
        servings        INTEGER,
        "position"      INTEGER NOT NULL DEFAULT 0,
        "createdAt"     TIMESTAMPTZ DEFAULT NOW()
      )
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_recipe_meal_plan_items_plan
        ON recipe_meal_plan_items ("planId", "position")
    `);

    // ── Finance ───────────────────────────────────────────────────────────────
    await client.query(`
      CREATE TABLE IF NOT EXISTS fin_accounts (
        id          SERIAL PRIMARY KEY,
        "userId"    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        code        TEXT NOT NULL,
        name        TEXT NOT NULL,
        type        TEXT NOT NULL CHECK(type IN ('asset','liability','equity','income','expense')),
        "isSystem"  BOOLEAN DEFAULT FALSE,
        "createdAt" TIMESTAMPTZ DEFAULT NOW(),
        UNIQUE("userId", code)
      )
    `);

    // fin_clients retired — merged into the CRM `clients` table. See
    // docs/crm-migration.md. fin_invoices links to clients via "clientRef",
    // added further below once the `clients` table exists.
    await client.query(`
      CREATE TABLE IF NOT EXISTS fin_invoices (
        id           SERIAL PRIMARY KEY,
        "userId"     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        number       TEXT NOT NULL,
        status       TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','sent','paid','void')),
        "issueDate"  DATE NOT NULL DEFAULT CURRENT_DATE,
        "dueDate"    DATE,
        subtotal     NUMERIC(10,2) NOT NULL DEFAULT 0,
        gst          NUMERIC(10,2) NOT NULL DEFAULT 0,
        total        NUMERIC(10,2) NOT NULL DEFAULT 0,
        notes        TEXT,
        "paidAt"     TIMESTAMPTZ,
        "createdAt"  TIMESTAMPTZ DEFAULT NOW(),
        "updatedAt"  TIMESTAMPTZ DEFAULT NOW(),
        UNIQUE("userId", number)
      )
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS fin_invoice_send_log (
        id            SERIAL PRIMARY KEY,
        "invoiceId"   INTEGER NOT NULL REFERENCES fin_invoices(id) ON DELETE CASCADE,
        "userId"      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        "sentTo"      TEXT NOT NULL,
        cc            TEXT,
        provider      TEXT,
        "messageId"   TEXT,
        "pdfAttached" BOOLEAN NOT NULL DEFAULT FALSE,
        ok            BOOLEAN NOT NULL DEFAULT TRUE,
        error         TEXT,
        "sentAt"      TIMESTAMPTZ DEFAULT NOW()
      )
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_fin_invoice_send_log_invoice ON fin_invoice_send_log("invoiceId", "sentAt" DESC)`);
    // Activity-log detail (2026-11): what was sent, from where, and what the mail server said per address
    for (const col of [
      `subject TEXT`, `"fromAddr" TEXT`, `"attachmentName" TEXT`, `"attachmentBytes" INTEGER`,
      `accepted TEXT`, `rejected TEXT`, `"serverResponse" TEXT`,
    ]) {
      await client.query(`ALTER TABLE fin_invoice_send_log ADD COLUMN IF NOT EXISTS ${col}`);
    }

    await client.query(`
      CREATE TABLE IF NOT EXISTS fin_invoice_items (
        id           SERIAL PRIMARY KEY,
        "invoiceId"  INTEGER NOT NULL REFERENCES fin_invoices(id) ON DELETE CASCADE,
        description  TEXT NOT NULL,
        qty          NUMERIC(10,2) NOT NULL DEFAULT 1,
        "unitPrice"  NUMERIC(10,2) NOT NULL DEFAULT 0,
        gst          NUMERIC(10,2) NOT NULL DEFAULT 0,
        amount       NUMERIC(10,2) NOT NULL DEFAULT 0
      )
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS fin_expenses (
        id           SERIAL PRIMARY KEY,
        "userId"     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        date         DATE NOT NULL DEFAULT CURRENT_DATE,
        description  TEXT NOT NULL,
        amount       NUMERIC(10,2) NOT NULL,
        gst          NUMERIC(10,2) NOT NULL DEFAULT 0,
        category     TEXT,
        supplier     TEXT,
        "createdAt"  TIMESTAMPTZ DEFAULT NOW()
      )
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS expense_review_queue (
        id               SERIAL PRIMARY KEY,
        "userId"         INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        "gmailMessageId" TEXT NOT NULL,
        "threadId"       TEXT,
        vendor           TEXT,
        amount           NUMERIC(10,2),
        "invoiceDate"    DATE,
        category         TEXT,
        "s3Url"          TEXT, -- NOTE: despite the name, this is a local disk path under
                                -- UPLOAD_DIR/invoices/{year}/{month}/... (no S3 in this app,
                                -- see server/services/expenseReviewService.js) — column named
                                -- s3Url to match the original spec, not an actual S3 URL.
        "rawExtraction"  JSONB,
        "reviewStatus"   TEXT NOT NULL DEFAULT 'pending'
          CHECK ("reviewStatus" IN ('pending','approved','rejected','duplicate')),
        "expenseCreated" BOOLEAN NOT NULL DEFAULT FALSE,
        "expenseId"      INTEGER REFERENCES fin_expenses(id) ON DELETE SET NULL,
        paid             BOOLEAN NOT NULL DEFAULT FALSE,
        "paidDate"       DATE,
        "createdAt"      TIMESTAMPTZ DEFAULT NOW(),
        "updatedAt"      TIMESTAMPTZ DEFAULT NOW()
      )
    `);
    await client.query(`CREATE UNIQUE INDEX IF NOT EXISTS idx_expense_review_gmail_msg ON expense_review_queue ("userId","gmailMessageId")`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_expense_review_status ON expense_review_queue ("userId","reviewStatus")`);

    // Vault Shelf (docs/vault-shelf.md): a clipboard capture pushed from the Windows app lands here too, with no Gmail message behind it.
    // gmailMessageId therefore becomes optional (the unique index above still stops a repeated Gmail message: NULLs never collide),
    // `source` says where the row came from ('gmail' for everything that existed before, 'shelf'), and sizeBytes counts a saved image
    // against the Shelf storage quota. Additive and safe to run on every boot.
    await client.query(`ALTER TABLE expense_review_queue ALTER COLUMN "gmailMessageId" DROP NOT NULL`);
    await client.query(`ALTER TABLE expense_review_queue ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'gmail'`);
    await client.query(`ALTER TABLE expense_review_queue ADD COLUMN IF NOT EXISTS "sizeBytes" INTEGER`);

    await client.query(`
      CREATE TABLE IF NOT EXISTS fin_wages (
        id             SERIAL PRIMARY KEY,
        "userId"       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        date           DATE NOT NULL DEFAULT CURRENT_DATE,
        employee       TEXT NOT NULL,
        gross          NUMERIC(10,2) NOT NULL,
        tax            NUMERIC(10,2) NOT NULL DEFAULT 0,
        superannuation NUMERIC(10,2) NOT NULL DEFAULT 0,
        net            NUMERIC(10,2) NOT NULL,
        "createdAt"    TIMESTAMPTZ DEFAULT NOW()
      )
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS fin_journal_entries (
        id          SERIAL PRIMARY KEY,
        "userId"    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        date        DATE NOT NULL DEFAULT CURRENT_DATE,
        description TEXT NOT NULL,
        reference   TEXT,
        type        TEXT NOT NULL DEFAULT 'manual' CHECK(type IN ('manual','invoice','payment','expense','wage')),
        "sourceId"  INTEGER,
        "createdAt" TIMESTAMPTZ DEFAULT NOW()
      )
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS fin_journal_lines (
        id          SERIAL PRIMARY KEY,
        "entryId"   INTEGER NOT NULL REFERENCES fin_journal_entries(id) ON DELETE CASCADE,
        "accountId" INTEGER NOT NULL REFERENCES fin_accounts(id) ON DELETE RESTRICT,
        debit       NUMERIC(10,2) NOT NULL DEFAULT 0,
        credit      NUMERIC(10,2) NOT NULL DEFAULT 0
      )
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS fin_bas_quarters (
        id             SERIAL PRIMARY KEY,
        "userId"       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        from_date      DATE NOT NULL,
        to_date        DATE NOT NULL,
        status         TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','reconciled','lodged','paid')),
        reconciled_at  TIMESTAMPTZ,
        lodged_at      TIMESTAMPTZ,
        paid_at        TIMESTAMPTZ,
        "createdAt"    TIMESTAMPTZ DEFAULT NOW(),
        "updatedAt"    TIMESTAMPTZ DEFAULT NOW(),
        UNIQUE("userId", from_date)
      )
    `);

    // ── Mood check-ins ────────────────────────────────────────────────────────
    await client.query(`
      CREATE TABLE IF NOT EXISTS mood_wheel_config (
        id         SERIAL PRIMARY KEY,
        user_id    INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
        config     TEXT NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS mood_checkins (
        id                SERIAL PRIMARY KEY,
        user_id           INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        entity_type       TEXT NOT NULL,
        entity_id         TEXT,
        core_emotion      TEXT NOT NULL,
        secondary_emotion TEXT,
        tertiary_emotion  TEXT,
        intensity         INTEGER NOT NULL DEFAULT 5 CHECK(intensity BETWEEN 1 AND 10),
        body_locations    TEXT,
        note              TEXT,
        created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);

    // ── Clients ───────────────────────────────────────────────────────────────
    await client.query(`
      CREATE TABLE IF NOT EXISTS clients (
        id                  SERIAL PRIMARY KEY,
        "userId"            INTEGER REFERENCES users(id) ON DELETE CASCADE,
        name                VARCHAR(255) NOT NULL,
        company             VARCHAR(255),
        status              VARCHAR(20) DEFAULT 'active'
                            CHECK (status IN ('prospect','active','paused','archived')),
        "communicationPref" VARCHAR(50),
        "howTheyWork"       TEXT,
        "startDate"         DATE,
        tags                JSON,
        notes               TEXT,
        "createdAt"         TIMESTAMP DEFAULT NOW(),
        "updatedAt"         TIMESTAMP DEFAULT NOW()
      )
    `);

    // Plans can belong to a CRM client and to one of that client's projects (a `projects` row with projectType 'client'). Added here, after
    // `clients` exists. The service checks both are the person's own and that the project belongs to the client (docs/plans.md "Clients").
    await client.query(`ALTER TABLE plans ADD COLUMN IF NOT EXISTS "clientId" INTEGER REFERENCES clients(id) ON DELETE SET NULL`);
    await client.query(`ALTER TABLE plans ADD COLUMN IF NOT EXISTS "clientProjectId" INTEGER REFERENCES projects(id) ON DELETE SET NULL`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_plans_client ON plans ("userId", "clientId")`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_plans_client_project ON plans ("userId", "clientProjectId")`);
    // Diagrams (2026-11-20) can be filed under a CRM client and one of its projects too, the same way and checked by the same rules
    // (plans.resolveClientLink). Added here for the same reason: drawings is created before clients.
    await client.query(`ALTER TABLE drawings ADD COLUMN IF NOT EXISTS "clientId" INTEGER REFERENCES clients(id) ON DELETE SET NULL`);
    await client.query(`ALTER TABLE drawings ADD COLUMN IF NOT EXISTS "clientProjectId" INTEGER REFERENCES projects(id) ON DELETE SET NULL`);
    // Tickets (docs/tickets.md): internal work items shared by everyone with the `tickets` feature (no "userId": the workspace's tickets, not one
    // person's). Created here, after `clients`. The number shown is T-<id>. Comments and the automatic change history are ticket_events.
    await client.query(`
      CREATE TABLE IF NOT EXISTS tickets (
        id                SERIAL PRIMARY KEY,
        title             TEXT NOT NULL,
        description       TEXT NOT NULL DEFAULT '',
        type              TEXT NOT NULL DEFAULT 'client' CHECK (type IN ('client','bug','admin','idea')),
        status            TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','in_progress','waiting','done')),
        priority          TEXT NOT NULL DEFAULT 'medium' CHECK (priority IN ('high','medium','low')),
        "dueDate"         DATE,
        "clientId"        INTEGER REFERENCES clients(id) ON DELETE SET NULL,
        "clientProjectId" INTEGER REFERENCES projects(id) ON DELETE SET NULL,
        "createdBy"       INTEGER REFERENCES users(id) ON DELETE SET NULL,
        "assigneeId"      INTEGER REFERENCES users(id) ON DELETE SET NULL,
        "sourceKind"      TEXT,
        "sourceId"        TEXT,
        "sourceLabel"     TEXT,
        "createdAt"       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        "updatedAt"       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        "closedAt"        TIMESTAMPTZ
      )
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_tickets_status ON tickets (status, "updatedAt" DESC)`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_tickets_assignee ON tickets ("assigneeId")`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_tickets_client ON tickets ("clientId")`);
    await client.query(`
      CREATE TABLE IF NOT EXISTS ticket_events (
        id          SERIAL PRIMARY KEY,
        "ticketId"  INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
        "userId"    INTEGER REFERENCES users(id) ON DELETE SET NULL,
        kind        TEXT NOT NULL CHECK (kind IN ('comment','change')),
        body        TEXT NOT NULL,
        "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_ticket_events_ticket ON ticket_events ("ticketId", "createdAt")`);
    // the day each person was last sent the Tickets daily digest (services/ticketDigest.js), so a restart cannot send twice
    await client.query(`
      CREATE TABLE IF NOT EXISTS ticket_digest_log (
        "userId"     INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        "lastSentOn" DATE NOT NULL,
        "lastSentAt" TIMESTAMPTZ NOT NULL
      )
    `);
    // Related emails on a ticket (services/ticketEmails.js): private to the person whose Gmail they came from, so every row carries "userId".
    // status: suggested (found by a search), attached (kept on the ticket), excluded (dismissed: never suggested again on this ticket).
    await client.query(`
      CREATE TABLE IF NOT EXISTS ticket_emails (
        "ticketId"  INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
        "userId"    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        "threadId"  TEXT NOT NULL,
        subject     TEXT NOT NULL DEFAULT '',
        "fromAddr"  TEXT NOT NULL DEFAULT '',
        "sentAt"    TIMESTAMPTZ,
        snippet     TEXT NOT NULL DEFAULT '',
        status      TEXT NOT NULL DEFAULT 'suggested' CHECK (status IN ('suggested','attached','excluded')),
        "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY ("ticketId", "userId", "threadId")
      )
    `);
    // when each person last searched their Gmail for a ticket (the "Regrab emails" button shows it)
    await client.query(`
      CREATE TABLE IF NOT EXISTS ticket_email_runs (
        "ticketId"  INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
        "userId"    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        "lastRunAt" TIMESTAMPTZ NOT NULL,
        PRIMARY KEY ("ticketId", "userId")
      )
    `);
    // a task made from a ticket ("Make a task") points back at it; deleting the ticket leaves the task
    await client.query(`ALTER TABLE tasks ADD COLUMN IF NOT EXISTS "ticketId" INTEGER REFERENCES tickets(id) ON DELETE SET NULL`);
    // an invoice or quote can be linked to a ticket (progressive billing: several per ticket); deleting the ticket keeps the invoice
    await client.query(`ALTER TABLE fin_invoices ADD COLUMN IF NOT EXISTS "ticketId" INTEGER REFERENCES tickets(id) ON DELETE SET NULL`);
    // Email Follow-Up cases can name a CRM client. ef_cases is created earlier in this file, before clients, so the column is added here
    // (a no-op on databases that already have it). Test: node server/db.freshSchema.test.js
    await client.query(`ALTER TABLE ef_cases ADD COLUMN IF NOT EXISTS "clientId" INTEGER REFERENCES clients(id) ON DELETE SET NULL`);

    // Password Vault: zero-knowledge. The browser derives the key from a master password and encrypts every entry (AES-256-GCM); the server
    // keeps only the key settings (salt, iteration count, a check blob) and ciphertext. "clientId" is the one plain field: it is how an entry
    // is linked to a CRM client. See docs/password-vault.md.
    await client.query(`
      CREATE TABLE IF NOT EXISTS password_vault_keys (
        "userId"         INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        kdf              TEXT NOT NULL,
        "kdfIterations"  INTEGER NOT NULL,
        salt             TEXT NOT NULL,
        verifier         JSONB NOT NULL,
        "keyVersion"     INTEGER NOT NULL DEFAULT 1,
        "createdAt"      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        "updatedAt"      TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await client.query(`
      CREATE TABLE IF NOT EXISTS password_vault_entries (
        id             SERIAL PRIMARY KEY,
        "userId"       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        "clientId"     INTEGER REFERENCES clients(id) ON DELETE SET NULL,
        iv             TEXT NOT NULL,
        ciphertext     TEXT NOT NULL,
        "keyVersion"   INTEGER NOT NULL DEFAULT 1,
        "createdAt"    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        "updatedAt"    TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_password_vault_entries_user ON password_vault_entries ("userId", "updatedAt" DESC)`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_password_vault_entries_client ON password_vault_entries ("clientId") WHERE "clientId" IS NOT NULL`);

    await client.query(`
      CREATE TABLE IF NOT EXISTS client_contacts (
        id          SERIAL PRIMARY KEY,
        "clientId"  INTEGER REFERENCES clients(id) ON DELETE CASCADE,
        name        VARCHAR(255) NOT NULL,
        role        VARCHAR(100),
        email       VARCHAR(255),
        phone       VARCHAR(50),
        "isPrimary" BOOLEAN DEFAULT FALSE,
        "createdAt" TIMESTAMP DEFAULT NOW()
      )
    `);

    // client_touchpoints is superseded by client_interactions below (kept as
    // a real single timeline table instead of one log table + a JS-side
    // reconstruction from crm_audit_log — see docs/crm-migration.md). Table
    // creation kept here so a pre-existing DB still boots; it holds no rows
    // going forward and nothing reads/writes it.
    await client.query(`
      CREATE TABLE IF NOT EXISTS client_touchpoints (
        id          SERIAL PRIMARY KEY,
        "clientId"  INTEGER REFERENCES clients(id) ON DELETE CASCADE,
        "contactId" INTEGER REFERENCES client_contacts(id) ON DELETE SET NULL,
        type        VARCHAR(20) CHECK (type IN ('call','email','meeting','decision','milestone','other')),
        date        DATE NOT NULL,
        note        TEXT,
        "createdAt" TIMESTAMP DEFAULT NOW()
      )
    `);

    // ── CRM: single interaction timeline ────────────────────────────────────
    // Replaces client_touchpoints + JS-side reconstruction of deal-stage/
    // contact history from crm_audit_log. Every logged call/email/meeting,
    // every deal stage change, and every contact add/remove is one row here
    // — the activity feed is now a single ORDER BY, not a 3-source merge.
    // Tasks stay in their own table (used well beyond the CRM — Kanban,
    // calendar, matrix) and are joined into the feed by clientId, not moved.
    // type list per docs/crm-activity-model.md §3: the spec's five
    // (call/email/meeting/note/case_update) plus the pre-existing
    // decision/milestone/other (real Touchpoints dropdown options) and
    // deal_stage/contact (system-generated bookkeeping rows) — extending
    // the enum honestly rather than collapsing real distinctions into
    // 'note' just to match the spec's illustrative word list.
    await client.query(`
      CREATE TABLE IF NOT EXISTS client_interactions (
        id          SERIAL PRIMARY KEY,
        "clientId"  INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
        "userId"    INTEGER REFERENCES users(id) ON DELETE SET NULL,
        type        VARCHAR(20) NOT NULL CHECK (type IN
                      ('call','email','meeting','decision','milestone','other','deal_stage','contact','note','case_update')),
        source      VARCHAR(20) NOT NULL DEFAULT 'manual' CHECK (source IN ('manual','gmail_sync','system')),
        date        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        title       TEXT,
        note        TEXT,
        "contactId" INTEGER REFERENCES client_contacts(id) ON DELETE SET NULL,
        "dealId"    INTEGER,
        "needsFollowUp" BOOLEAN NOT NULL DEFAULT FALSE,
        "taskId"    INTEGER REFERENCES tasks(id) ON DELETE SET NULL,
        "createdAt" TIMESTAMP DEFAULT NOW()
      )
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_client_interactions_client ON client_interactions("clientId", date DESC)`);

    // ── Vault Shelf (docs/vault-shelf.md) ────────────────────────────────────
    // The Windows clipboard app proves itself with an "ingest-only" key: shelf_tokens holds only the SHA-256 of each key (shown once when made),
    // what it may do (scopes), and when it was last used / revoked. A revoked key stays as a row so the list can say so.
    await client.query(`
      CREATE TABLE IF NOT EXISTS shelf_tokens (
        id          SERIAL PRIMARY KEY,
        "userId"    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        label       TEXT NOT NULL,
        "tokenHash" TEXT NOT NULL UNIQUE,
        prefix      TEXT NOT NULL,
        last4       TEXT NOT NULL,
        scopes      TEXT[] NOT NULL DEFAULT '{}',
        "expiresAt"  TIMESTAMPTZ,
        "lastUsedAt" TIMESTAMPTZ,
        "revokedAt"  TIMESTAMPTZ,
        "createdAt"  TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_shelf_tokens_user ON shelf_tokens("userId")`);
    // One row per clip the app has pushed to one route, so a retry after a dropped connection answers "already have it" instead of making a
    // second note / queue row. "resultId" stays NULL while the first request is still working.
    await client.query(`
      CREATE TABLE IF NOT EXISTS shelf_ingests (
        id          SERIAL PRIMARY KEY,
        "userId"    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        "clipId"    TEXT NOT NULL,
        route       TEXT NOT NULL,
        "resultId"  INTEGER,
        "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE ("userId", "clipId", route)
      )
    `);
    // Captures sent to the CRM with no client chosen wait here (the CRM page shows "Unfiled from Shelf"); assigning one turns it into a real
    // client_interactions row. A separate table on purpose: client_interactions."clientId" stays NOT NULL, so no CRM query changes.
    await client.query(`
      CREATE TABLE IF NOT EXISTS shelf_inbox (
        id          SERIAL PRIMARY KEY,
        "userId"    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        kind        TEXT NOT NULL DEFAULT 'text' CHECK (kind IN ('text','image')),
        title       TEXT,
        body        TEXT,
        "filePath"  TEXT,
        "mimeType"  TEXT,
        "sizeBytes" INTEGER NOT NULL DEFAULT 0,
        "sourceApp" TEXT,
        "tokenId"   INTEGER REFERENCES shelf_tokens(id) ON DELETE SET NULL,
        "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_shelf_inbox_user ON shelf_inbox("userId", "createdAt" DESC)`);

    // ── Migration for a pre-existing client_interactions (this table
    // shipped once already this session with a narrower shape) — additive/
    // widening only, safe to run every boot. See docs/crm-activity-model.md.
    await client.query(`ALTER TABLE client_interactions ADD COLUMN IF NOT EXISTS "source" VARCHAR(20) NOT NULL DEFAULT 'manual'`);
    await client.query(`ALTER TABLE client_interactions ADD COLUMN IF NOT EXISTS "needsFollowUp" BOOLEAN NOT NULL DEFAULT FALSE`);
    await client.query(`ALTER TABLE client_interactions ADD COLUMN IF NOT EXISTS "taskId" INTEGER REFERENCES tasks(id) ON DELETE SET NULL`);
    // Client email sync (docs/crm-email-sync.md): the email domains that identify a client, when its mail was last read, and the key
    // (thread:<gmail thread id>) that stops a thread being logged twice.
    await client.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS "emailDomains" JSONB NOT NULL DEFAULT '[]'::jsonb`);
    await client.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS "emailSyncedAt" TIMESTAMPTZ`);
    await client.query(`ALTER TABLE client_interactions ADD COLUMN IF NOT EXISTS "externalId" TEXT`);
    await client.query(`CREATE UNIQUE INDEX IF NOT EXISTS idx_client_interactions_external ON client_interactions("clientId", "externalId") WHERE "externalId" IS NOT NULL`);
    // One time (2026-11-09): entries logged under the first email-sync rules (drafts counted, counts from a partial read) are put right by
    // reading every client's mail again from 1 July at the next daily run. The marker row makes this run once, never on later boots.
    const resync = await client.query(`INSERT INTO workspace_settings (key, value) VALUES ('client_email_resync_2026_11_09', 'done') ON CONFLICT (key) DO NOTHING RETURNING key`);
    if (resync.rows.length) await client.query(`UPDATE clients SET "emailSyncedAt" = NULL WHERE "emailSyncedAt" IS NOT NULL`);
    // Below the ADD COLUMN above — on a pre-existing table (not the fresh
    // CREATE TABLE just above), "needsFollowUp" doesn't exist until that
    // ALTER runs; a partial index referencing it any earlier fails outright.
    await client.query(`CREATE INDEX IF NOT EXISTS idx_client_interactions_followup ON client_interactions("clientId") WHERE "needsFollowUp"`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_client_interactions_task ON client_interactions("taskId")`);
    await client.query(`
      DO $$ BEGIN
        ALTER TABLE client_interactions ADD CONSTRAINT client_interactions_source_check
          CHECK (source IN ('manual','gmail_sync','system'));
      EXCEPTION WHEN duplicate_object THEN NULL;
      END $$;
    `);
    await client.query(`ALTER TABLE client_interactions ALTER COLUMN date TYPE TIMESTAMPTZ USING date::timestamptz`);
    await client.query(`ALTER TABLE client_interactions ALTER COLUMN date SET DEFAULT NOW()`);
    await client.query(`ALTER TABLE client_interactions DROP CONSTRAINT IF EXISTS client_interactions_type_check`);
    await client.query(`
      ALTER TABLE client_interactions ADD CONSTRAINT client_interactions_type_check
        CHECK (type IN ('call','email','meeting','decision','milestone','other','deal_stage','contact','note','case_update'))
    `);
    // "dealId" FK added further down, once client_deals exists (that table
    // is created after this one — see "CRM: Deals" below).

    // ── CRM: Deals — see docs/crm-deals-schema.md ─────────────────────────────
    await client.query(`
      CREATE TABLE IF NOT EXISTS client_deals (
        id                   SERIAL PRIMARY KEY,
        "userId"             INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        "clientId"           INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
        title                VARCHAR(255) NOT NULL,
        stage                VARCHAR(20) NOT NULL DEFAULT 'lead'
                             CHECK (stage IN ('lead','qualified','proposal','negotiation','won','lost')),
        value                NUMERIC(12,2),
        "expectedCloseDate"  DATE,
        "actualCloseDate"    DATE,
        "lostReason"         TEXT,
        notes                TEXT,
        "createdAt"          TIMESTAMP DEFAULT NOW(),
        "updatedAt"          TIMESTAMP DEFAULT NOW()
      )
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_client_deals_client ON client_deals("clientId")`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_client_deals_user ON client_deals("userId")`);

    // Cellar Planner enquiries from the website (server/routes/cellarLeadsRouter.js). After clients and client_deals because it references both.
    // status: new -> opened (a staff member opened the design) -> quoted (a quote PDF was made). "ipHash" is a one-way hash, kept only to spot floods.
    await client.query(`
      CREATE TABLE IF NOT EXISTS cellar_leads (
        id           SERIAL PRIMARY KEY,
        "userId"     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        "clientId"   INTEGER REFERENCES clients(id) ON DELETE SET NULL,
        "dealId"     INTEGER REFERENCES client_deals(id) ON DELETE SET NULL,
        name         VARCHAR(100) NOT NULL,
        email        VARCHAR(254) NOT NULL,
        phone        VARCHAR(24),
        message      TEXT,
        "designCode" VARCHAR(220) NOT NULL,
        summary      VARCHAR(400),
        "priceText"  VARCHAR(60),
        bottles      INTEGER,
        status       VARCHAR(10) NOT NULL DEFAULT 'new' CHECK (status IN ('new','opened','quoted')),
        "ipHash"     VARCHAR(24),
        "createdAt"  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        "updatedAt"  TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    // the visitor's state or territory (the website form asks for it); older enquiries have none
    await client.query(`ALTER TABLE cellar_leads ADD COLUMN IF NOT EXISTS state VARCHAR(3)`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_cellar_leads_user_created ON cellar_leads ("userId", "createdAt" DESC)`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_cellar_leads_dedupe ON cellar_leads ("userId", lower(email), "designCode")`);

    // Optional link from an activity entry to a client project. Additive; the client-wide
    // feed ignores it, the client project page filters on it.
    await client.query(`ALTER TABLE client_interactions ADD COLUMN IF NOT EXISTS "projectId" INTEGER REFERENCES projects(id) ON DELETE SET NULL`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_client_interactions_project ON client_interactions("projectId")`);

    // client_interactions."dealId" FK — deferred to here since client_deals
    // didn't exist yet when that table was created above.
    await client.query(`
      DO $$ BEGIN
        ALTER TABLE client_interactions ADD CONSTRAINT client_interactions_dealid_fkey
          FOREIGN KEY ("dealId") REFERENCES client_deals(id) ON DELETE SET NULL;
      EXCEPTION WHEN duplicate_object THEN NULL;
      END $$;
    `);

    // ── CRM: Client Info — durable facts about a client (ABN, an AdWords
    // username, a reference number), distinct from Activity/Tasks which are
    // timestamped events. Edited in place, not logged. See
    // docs/crm-activity-model.md Addendum 3. Explicitly never for
    // credentials/passwords — enforced at the UI/docs level, not the DB.
    await client.query(`
      CREATE TABLE IF NOT EXISTS client_custom_fields (
        id          SERIAL PRIMARY KEY,
        "clientId"  INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
        label       TEXT NOT NULL,
        value       TEXT NOT NULL,
        "createdAt" TIMESTAMP DEFAULT NOW()
      )
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_client_custom_fields_client ON client_custom_fields("clientId")`);

    // ── CRM: Cases — the "manage a multi-step process with a client" unit
    // (e.g. "lodge a software application") that touchpoints/tasks/activity
    // alone couldn't express as one thing: a case has steps (tasks tagged
    // "caseId") and its own update log (client_interactions tagged
    // "caseId"), viewed together in one place instead of scattered across
    // three sections. See server/routes/cases.js.
    await client.query(`
      CREATE TABLE IF NOT EXISTS client_cases (
        id          SERIAL PRIMARY KEY,
        "clientId"  INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
        "userId"    INTEGER REFERENCES users(id) ON DELETE SET NULL,
        title       TEXT NOT NULL,
        status      VARCHAR(10) NOT NULL DEFAULT 'open' CHECK (status IN ('open','waiting','closed')),
        "createdAt" TIMESTAMP DEFAULT NOW(),
        "updatedAt" TIMESTAMP DEFAULT NOW(),
        "closedAt"  TIMESTAMP
      )
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_client_cases_client ON client_cases("clientId")`);
    await client.query(`ALTER TABLE client_cases ADD COLUMN IF NOT EXISTS "contactId" INTEGER REFERENCES client_contacts(id) ON DELETE SET NULL`);
    await client.query(`ALTER TABLE tasks ADD COLUMN IF NOT EXISTS "caseId" INTEGER REFERENCES client_cases(id) ON DELETE CASCADE`);
    // Per docs/crm-activity-model.md §1/§4: enables "everything involving
    // this contact" queries, which had no join path before (tasks/cases
    // linked to a client, never to a specific person at that client).
    await client.query(`ALTER TABLE tasks ADD COLUMN IF NOT EXISTS "contactId" INTEGER REFERENCES client_contacts(id) ON DELETE SET NULL`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_tasks_contact ON tasks("contactId")`);
    await client.query(`ALTER TABLE client_interactions ADD COLUMN IF NOT EXISTS "caseId" INTEGER REFERENCES client_cases(id) ON DELETE CASCADE`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_tasks_case ON tasks("caseId")`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_client_interactions_case ON client_interactions("caseId")`);

    // Optional many-to-many: which contacts are stakeholders on a deal. Empty
    // = implicitly all of the client's contacts (current default behavior).
    await client.query(`
      CREATE TABLE IF NOT EXISTS deal_contacts (
        "dealId"    INTEGER NOT NULL REFERENCES client_deals(id) ON DELETE CASCADE,
        "contactId" INTEGER NOT NULL REFERENCES client_contacts(id) ON DELETE CASCADE,
        PRIMARY KEY ("dealId", "contactId")
      )
    `);

    // Additive tag only — client_touchpoints."clientId" is always set at
    // creation (every touchpoint is created via a client-scoped route), so
    // this never becomes an alternative path to the client; no query needs
    // to change to account for it. See docs/crm-deals-schema.md §4.
    await client.query(`ALTER TABLE client_touchpoints ADD COLUMN IF NOT EXISTS "dealId" INTEGER REFERENCES client_deals(id) ON DELETE SET NULL`);

    // Direct client/deal link, independent of projects."clientId" — lets a
    // task attach to a client/deal without needing a project wrapper.
    // Queries that reach a client only via projects."clientId" were updated
    // to also check these (see docs/crm-deals-schema.md §5):
    //   - server/routes/clients.js client-detail "open tasks" list
    //   - server/routes/tasks.js morning-digest queries
    await client.query(`ALTER TABLE tasks ADD COLUMN IF NOT EXISTS "clientId" INTEGER REFERENCES clients(id) ON DELETE SET NULL`);
    await client.query(`ALTER TABLE tasks ADD COLUMN IF NOT EXISTS "dealId" INTEGER REFERENCES client_deals(id) ON DELETE SET NULL`);

    // Attachments — entity-agnostic on purpose (docs/crm-deals-schema.md §10):
    // "entityType" is 'touchpoint' only for now, but the shape doesn't
    // hardcode that so tasks/deals can get attachments later without a new
    // table. Deliberately no FK to client_touchpoints(id) — cascading a
    // touchpoint delete would drop the row but not the file on disk, which
    // is worse than no cascade at all. Every touchpoint-delete path (single
    // delete, and client delete's cascade) explicitly deletes matching
    // attachment rows + files first — see server/routes/clients.js.
    await client.query(`
      CREATE TABLE IF NOT EXISTS attachments (
        id           SERIAL PRIMARY KEY,
        "userId"     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        "entityType" VARCHAR(30) NOT NULL,
        "entityId"   INTEGER NOT NULL,
        filename     TEXT NOT NULL,
        "storedPath" TEXT NOT NULL,
        "mimeType"   TEXT,
        "sizeBytes"  INTEGER,
        "createdAt"  TIMESTAMP DEFAULT NOW()
      )
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_attachments_entity ON attachments("entityType","entityId")`);
    // Voice-note audio kept on purpose: kind 'voice', removed after "expiresAt" (NULL = kept until deleted). See server/services/voiceAudio.js.
    await client.query(`ALTER TABLE attachments ADD COLUMN IF NOT EXISTS kind TEXT`);
    await client.query(`ALTER TABLE attachments ADD COLUMN IF NOT EXISTS "expiresAt" TIMESTAMPTZ`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_attachments_expires ON attachments("expiresAt") WHERE "expiresAt" IS NOT NULL`);

    // The text inside files attached to notes, so "Ask your notes" can find and quote it (server/services/noteFileText.js). One row per
    // attachment, removed with it. status 'none' = nothing to read (a photo, a scan, an old .doc), recorded so it is not tried again.
    await client.query(`
      CREATE TABLE IF NOT EXISTS attachment_text (
        attachment_id INTEGER PRIMARY KEY REFERENCES attachments(id) ON DELETE CASCADE,
        user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        status        TEXT NOT NULL,
        text          TEXT NOT NULL DEFAULT '',
        tsv           TSVECTOR,
        chars         INTEGER NOT NULL DEFAULT 0,
        updated_at    TIMESTAMPTZ DEFAULT NOW()
      )
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_attachment_text_user ON attachment_text(user_id)`);

    // ── clients / fin_clients merge — see docs/crm-migration.md (complete: ──
    // fin_clients dropped, fin_invoices links to clients via "clientRef") ──

    // Finance-only fields (abn, postal address) live here, 1:1 on the CRM
    // client, instead of merging them into the core `clients` table.
    await client.query(`
      CREATE TABLE IF NOT EXISTS client_billing_details (
        "clientId"  INTEGER PRIMARY KEY REFERENCES clients(id) ON DELETE CASCADE,
        abn         TEXT,
        address     TEXT,
        "createdAt" TIMESTAMP DEFAULT NOW(),
        "updatedAt" TIMESTAMP DEFAULT NOW()
      )
    `);

    // ── Mission Statements (versioned) ───────────────────────────────────────
    await client.query(`
      CREATE TABLE IF NOT EXISTS mission_statements (
        id             SERIAL PRIMARY KEY,
        user_id        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        version_number INTEGER NOT NULL,
        statement_text TEXT NOT NULL,
        wizard_data    JSONB,
        created_at     TIMESTAMPTZ DEFAULT NOW(),
        is_current     BOOLEAN DEFAULT FALSE,
        UNIQUE(user_id, version_number),
        CHECK (version_number > 0)
      )
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_mission_user_current
        ON mission_statements(user_id, is_current) WHERE is_current = true
    `);

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }

  // ── Post-commit: FKs, indexes, and RAG setup (all idempotent, best-effort) ──
  // These run outside the main transaction. Any individual failure is logged as
  // a warning so the server always starts, even without pgvector installed.

  // tasks.keyResultId → key_results (forward reference, added after both tables exist)
  await pool.query(`
    DO $$ BEGIN
      ALTER TABLE tasks
        ADD CONSTRAINT fk_tasks_keyresultid
        FOREIGN KEY ("keyResultId") REFERENCES key_results(id) ON DELETE SET NULL;
    EXCEPTION WHEN duplicate_object THEN NULL;
    END $$
  `);

  await pool.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_tasks_sharetoken
      ON tasks("shareToken") WHERE "shareToken" IS NOT NULL
  `);

  await pool.query(`CREATE INDEX IF NOT EXISTS idx_notes_user_id    ON notes(user_id)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_agent_suggestions_user_status ON agent_suggestions("userId", status, "createdAt" DESC)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_agent_suggestions_user_category ON agent_suggestions("userId", category, "createdAt" DESC)`);
  await pool.query(`ALTER TABLE agent_suggestions ADD COLUMN IF NOT EXISTS source TEXT`);
  await pool.query(`ALTER TABLE agent_suggestions ADD COLUMN IF NOT EXISTS fingerprint TEXT`);
  await pool.query(`ALTER TABLE agent_suggestions ADD COLUMN IF NOT EXISTS "implementationResult" JSONB`);
  await pool.query(`UPDATE agent_suggestions SET status = 'implement' WHERE status = 'apply'`);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_agent_suggestions_fingerprint
      ON agent_suggestions("userId", fingerprint)
      WHERE fingerprint IS NOT NULL
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_notes_project_id  ON notes(project_id)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_notes_user_updated ON notes(user_id, updated_at DESC)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_notes_user_created ON notes(user_id, created_at DESC)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_messages_session  ON messages("sessionId")`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_study_decks_user  ON study_decks("userId", "updatedAt" DESC)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_student_quizzes_user ON student_quizzes("userId", "updatedAt" DESC)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_student_quiz_attempts_user ON student_quiz_attempts("userId", "createdAt" DESC)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_student_quiz_attempts_quiz ON student_quiz_attempts("quizId", "createdAt" DESC)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_tasks_project     ON tasks("projectId")`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_sessions_project  ON sessions("projectId")`);

  // Full-text search GIN index
  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_search_index_fts
      ON search_index USING GIN (to_tsvector('english', COALESCE(title,'') || ' ' || COALESCE(body,'')))
  `);

  // ── Knowledge graph edges (semantic connections cache) ────────────────────

  await pool.query(`
    CREATE TABLE IF NOT EXISTS graph_edges (
      id          SERIAL PRIMARY KEY,
      source_id   TEXT NOT NULL,
      target_id   TEXT NOT NULL,
      edge_type   TEXT NOT NULL DEFAULT 'semantic',
      similarity  FLOAT,
      computed_at TIMESTAMPTZ DEFAULT NOW(),
      UNIQUE (source_id, target_id)
    )
  `);

  // ── RAG: pgvector + file_chunks (best-effort — server starts without it) ──

  try {
    await pool.query('CREATE EXTENSION IF NOT EXISTS vector');
  } catch (vecErr) {
    console.warn('[db] pgvector extension not available — RAG embeddings disabled:', vecErr.message);
  }

  try {
    // text-embedding-004 produces 768-dimensional embeddings
    await pool.query(`
      CREATE TABLE IF NOT EXISTS file_chunks (
        id          SERIAL PRIMARY KEY,
        file_id     INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
        project_id  INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        chunk_index INTEGER NOT NULL,
        chunk_text  TEXT NOT NULL,
        embedding   vector(768),
        created_at  TIMESTAMPTZ DEFAULT NOW()
      )
    `);
    // Migrate any existing installation that used a different dimension count
    await pool.query(`
      ALTER TABLE file_chunks ALTER COLUMN embedding TYPE vector(768)
    `);
  } catch (tblErr) {
    console.warn('[db] Could not create/migrate file_chunks table (pgvector may be missing):', tblErr.message);
  }

  try {
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_file_chunks_file_id ON file_chunks(file_id)`);
    await pool.query(`ALTER TABLE file_chunks ADD COLUMN IF NOT EXISTS embedding_source TEXT`);
  } catch (idxErr) {
    console.warn('[db] Could not create idx_file_chunks_file_id:', idxErr.message);
  }

  // IVFFlat index — requires data to exist to be useful; skipped on empty tables or without pgvector
  try {
    await pool.query(`
      CREATE INDEX IF NOT EXISTS idx_file_chunks_embedding
        ON file_chunks USING ivfflat (embedding vector_cosine_ops)
        WITH (lists = 100)
    `);
  } catch (idxErr) {
    console.warn('[db] Could not create IVFFlat index on file_chunks (normal on empty table):', idxErr.message);
  }

  // ── Multi-user: idempotent userId column additions ─────────────────────────
  await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS "isAdmin" BOOLEAN NOT NULL DEFAULT FALSE`);
  await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS "mustChangePassword" BOOLEAN NOT NULL DEFAULT FALSE`);
  // Per-user narrowing of workspace feature access. NULL/empty = inherit workspace defaults fully.
  // Keys present here can only turn a feature OFF for this user — never grant one the workspace has disabled.
  await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS "featureOverrides" JSONB`);
  // Accountant login: read-only view of ONE owner's Finance. See server/services/accountantAccess.js.
  await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS "accountantOfUserId" INTEGER REFERENCES users(id) ON DELETE CASCADE`);
  await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS "accessExpiresAt" TIMESTAMPTZ`);
  // Where Vault opens for this member (in-app path or https link). NULL = use the workspace default. See server/utils/landing.js.
  await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS "landingPath" TEXT`);
  // One time (2026-11-24): Vault opens on Home (/home, docs/home.md) instead of Shares. The workspace start page becomes /home, and admins
  // whose own start page was Shares follow it; members keep theirs. The marker row makes this run once, so a later change under Members stays.
  const homeLanding = await pool.query(`INSERT INTO workspace_settings (key, value) VALUES ('home_landing_2026_11_24', 'done') ON CONFLICT (key) DO NOTHING RETURNING key`);
  if (homeLanding.rows.length) {
    await pool.query(`INSERT INTO workspace_settings (key, value, "updatedAt") VALUES ('default_landing', '/home', NOW())
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, "updatedAt" = NOW()`);
    await pool.query(`UPDATE users SET "landingPath" = NULL WHERE "isAdmin" = TRUE AND "landingPath" = '/shares'`);
  }
  await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS "disabledAt" TIMESTAMPTZ`);
  // Append-only record of everything an accountant does (logins, views, exports, refused attempts).
  await pool.query(`
    CREATE TABLE IF NOT EXISTS accountant_access_log (
      id          BIGSERIAL PRIMARY KEY,
      "actorId"   INTEGER NOT NULL,
      "ownerId"   INTEGER NOT NULL,
      "actorEmail" TEXT,
      kind        TEXT NOT NULL CHECK (kind IN ('login','view','export','denied')),
      method      TEXT,
      path        TEXT,
      query       TEXT,
      status      INTEGER,
      ip          TEXT,
      "userAgent" TEXT,
      "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_acc_log_owner_created ON accountant_access_log ("ownerId", "createdAt" DESC)`);
  await pool.query(`
    CREATE OR REPLACE FUNCTION accountant_log_immutable() RETURNS trigger AS $$
    BEGIN
      RAISE EXCEPTION 'accountant_access_log is append-only';
    END;
    $$ LANGUAGE plpgsql
  `);
  await pool.query(`DROP TRIGGER IF EXISTS trg_accountant_log_immutable ON accountant_access_log`);
  await pool.query(`CREATE TRIGGER trg_accountant_log_immutable BEFORE UPDATE OR DELETE ON accountant_access_log FOR EACH ROW EXECUTE FUNCTION accountant_log_immutable()`);
  await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS "lastLoginAt" TIMESTAMPTZ`);
  await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS "lastActiveAt" TIMESTAMPTZ`);
  // One-off-safe backfill from surviving sessions (only fills blanks)
  await pool.query(`
    UPDATE users u SET "lastLoginAt" = s.m
    FROM (SELECT "userId", MAX("createdAt") AS m FROM auth_sessions GROUP BY "userId") s
    WHERE s."userId" = u.id AND u."lastLoginAt" IS NULL
  `);
  await pool.query(`ALTER TABLE projects ADD COLUMN IF NOT EXISTS "userId" INTEGER REFERENCES users(id) ON DELETE CASCADE`);
  await pool.query(`ALTER TABLE folders ADD COLUMN IF NOT EXISTS "userId" INTEGER REFERENCES users(id) ON DELETE CASCADE`);
  await pool.query(`ALTER TABLE personas ADD COLUMN IF NOT EXISTS "userId" INTEGER REFERENCES users(id) ON DELETE CASCADE`);
  await pool.query(`ALTER TABLE prompts ADD COLUMN IF NOT EXISTS "userId" INTEGER REFERENCES users(id) ON DELETE CASCADE`);
  await pool.query(`ALTER TABLE tasks ADD COLUMN IF NOT EXISTS "userId" INTEGER REFERENCES users(id) ON DELETE CASCADE`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_tasks_milestone ON tasks("userId", "isMilestone") WHERE "isMilestone" = 1`);
  await pool.query(`ALTER TABLE task_templates ADD COLUMN IF NOT EXISTS "userId" INTEGER REFERENCES users(id) ON DELETE CASCADE`);
  // When true, applying the template creates one task per step (in order) instead of one task with subtasks.
  await pool.query(`ALTER TABLE task_templates ADD COLUMN IF NOT EXISTS "asSeparateTasks" BOOLEAN NOT NULL DEFAULT FALSE`);
  await pool.query(`ALTER TABLE objectives ADD COLUMN IF NOT EXISTS "userId" INTEGER REFERENCES users(id) ON DELETE CASCADE`);
  await pool.query(`ALTER TABLE sessions ADD COLUMN IF NOT EXISTS "userId" INTEGER REFERENCES users(id) ON DELETE SET NULL`);
  await pool.query(`ALTER TABLE prompt_chains ADD COLUMN IF NOT EXISTS "userId" INTEGER REFERENCES users(id) ON DELETE CASCADE`);

  // Backfill existing rows to user 1
  await pool.query(`UPDATE projects SET "userId" = 1 WHERE "userId" IS NULL`);
  await pool.query(`UPDATE folders SET "userId" = 1 WHERE "userId" IS NULL`);
  await pool.query(`UPDATE personas SET "userId" = 1 WHERE "userId" IS NULL`);
  await pool.query(`UPDATE prompts SET "userId" = 1 WHERE "userId" IS NULL`);
  await pool.query(`UPDATE tasks SET "userId" = 1 WHERE "userId" IS NULL`);
  await pool.query(`UPDATE task_templates SET "userId" = 1 WHERE "userId" IS NULL`);
  await pool.query(`UPDATE objectives SET "userId" = 1 WHERE "userId" IS NULL`);
  await pool.query(`UPDATE sessions SET "userId" = 1 WHERE "userId" IS NULL`);
  await pool.query(`UPDATE prompt_chains SET "userId" = 1 WHERE "userId" IS NULL`);
  await pool.query(`UPDATE users SET "isAdmin" = TRUE WHERE id = 1`);

  // Settings: change PK to composite (userId, key) for per-user settings
  await pool.query(`
    DO $$
    BEGIN
      IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_name = 'settings' AND column_name = 'userId'
      ) THEN
        ALTER TABLE settings ADD COLUMN "userId" INTEGER REFERENCES users(id) ON DELETE CASCADE;
        UPDATE settings SET "userId" = 1;
        ALTER TABLE settings DROP CONSTRAINT settings_pkey;
        ALTER TABLE settings ADD PRIMARY KEY ("userId", key);
      END IF;
    END $$
  `);

  // Finance: idempotent column additions
  await pool.query(`ALTER TABLE fin_expenses ADD COLUMN IF NOT EXISTS receipt_path TEXT`);
  await pool.query(`ALTER TABLE fin_expenses ADD COLUMN IF NOT EXISTS "updatedAt" TIMESTAMPTZ DEFAULT NOW()`);
  await pool.query(`ALTER TABLE fin_accounts ADD COLUMN IF NOT EXISTS "updatedAt" TIMESTAMPTZ DEFAULT NOW()`);

  // Payment account on expenses (which account was credited — defaults to Bank if null)
  await pool.query(`ALTER TABLE fin_expenses ADD COLUMN IF NOT EXISTS "paidViaId" INTEGER REFERENCES fin_accounts(id) ON DELETE SET NULL`);
  await pool.query(`ALTER TABLE fin_expenses ADD COLUMN IF NOT EXISTS "ccSettled" BOOLEAN NOT NULL DEFAULT FALSE`);

  // Suppliers
  await pool.query(`
    CREATE TABLE IF NOT EXISTS fin_suppliers (
      id          SERIAL PRIMARY KEY,
      "userId"    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name        TEXT NOT NULL,
      email       TEXT,
      phone       TEXT,
      abn         TEXT,
      website     TEXT,
      notes       TEXT,
      "isActive"  BOOLEAN NOT NULL DEFAULT TRUE,
      "createdAt" TIMESTAMPTZ DEFAULT NOW(),
      "updatedAt" TIMESTAMPTZ DEFAULT NOW()
    )
  `);

  // Income / Expense transaction codes
  await pool.query(`
    CREATE TABLE IF NOT EXISTS fin_tx_codes (
      id          SERIAL PRIMARY KEY,
      "userId"    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      code        TEXT NOT NULL,
      name        TEXT NOT NULL,
      type        TEXT NOT NULL CHECK(type IN ('income','expense')),
      description TEXT,
      "isSystem"  BOOLEAN NOT NULL DEFAULT FALSE,
      "isActive"  BOOLEAN NOT NULL DEFAULT TRUE,
      "createdAt" TIMESTAMPTZ DEFAULT NOW(),
      "updatedAt" TIMESTAMPTZ DEFAULT NOW(),
      UNIQUE("userId", code)
    )
  `);

  // Link tx codes to invoice items and expenses
  await pool.query(`ALTER TABLE fin_invoice_items ADD COLUMN IF NOT EXISTS "txCodeId" INTEGER REFERENCES fin_tx_codes(id) ON DELETE SET NULL`);
  await pool.query(`ALTER TABLE fin_expenses ADD COLUMN IF NOT EXISTS "txCodeId" INTEGER REFERENCES fin_tx_codes(id) ON DELETE SET NULL`);

  // Fix journal entries type CHECK to include 'bas'
  await pool.query(`
    DO $$
    BEGIN
      ALTER TABLE fin_journal_entries DROP CONSTRAINT IF EXISTS fin_journal_entries_type_check;
      ALTER TABLE fin_journal_entries
        ADD CONSTRAINT fin_journal_entries_type_check
        CHECK(type IN ('manual','invoice','payment','expense','wage','bas','interest'));
    EXCEPTION WHEN OTHERS THEN NULL;
    END $$
  `);

  // ── Usage logs ────────────────────────────────────────────────────────────
  await pool.query(`
    CREATE TABLE IF NOT EXISTS usage_logs (
      id BIGSERIAL PRIMARY KEY,
      user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
      session_id TEXT,
      model_id TEXT NOT NULL,
      input_tokens INTEGER NOT NULL DEFAULT 0,
      output_tokens INTEGER NOT NULL DEFAULT 0,
      estimated_cost_usd NUMERIC(10,8) NOT NULL DEFAULT 0,
      feature TEXT NOT NULL DEFAULT 'chat',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS usage_logs_user_created
    ON usage_logs(user_id, created_at DESC)
  `);
  await pool.query(`ALTER TABLE usage_logs ADD COLUMN IF NOT EXISTS cache_read_tokens INTEGER NOT NULL DEFAULT 0`);
  await pool.query(`ALTER TABLE usage_logs ADD COLUMN IF NOT EXISTS cache_creation_tokens INTEGER NOT NULL DEFAULT 0`);
  // How long the model call took (callModel times it; NULL for rows from callers that do not pass it). Code Map → Models (docs/code-map.md).
  await pool.query(`ALTER TABLE usage_logs ADD COLUMN IF NOT EXISTS latency_ms INTEGER`);
  // TRUE when a tool's backup model answered because its primary failed (only News digest has a backup setting today).
  await pool.query(`ALTER TABLE usage_logs ADD COLUMN IF NOT EXISTS fallback BOOLEAN NOT NULL DEFAULT FALSE`);
  // Model calls that failed, recorded by callModel. Kept out of usage_logs so Usage & Cost counts and totals are unchanged. No prompt or
  // reply text: the model, the calling files (to find the tool) and the error message, cut short. Pruned after 90 days by the Models check.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS model_call_errors (
      id          BIGSERIAL PRIMARY KEY,
      model_id    TEXT NOT NULL,
      callers     TEXT NOT NULL DEFAULT '',
      error       TEXT NOT NULL DEFAULT '',
      latency_ms  INTEGER,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_model_call_errors_created ON model_call_errors (created_at DESC)`);

  // Which parts of Vault get opened (Admin -> Which tools get used). Counts only: a section key (the nav id, e.g. 'notes'), a day and a number.
  // Nothing about what was on the page. Used to decide which tools earn their place in the menu.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS app_visits (
      "userId" INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      day      DATE NOT NULL,
      key      TEXT NOT NULL,
      visits   INTEGER NOT NULL DEFAULT 1,
      PRIMARY KEY ("userId", day, key)
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_app_visits_day ON app_visits(day)`);

  await pool.query(`CREATE INDEX IF NOT EXISTS idx_mood_checkins_user ON mood_checkins(user_id, created_at DESC)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_mood_checkins_entity ON mood_checkins(entity_type, entity_id)`);

  // ── Mood sessions (inquiry journeys) ──────────────────────────────────────
  await pool.query(`
    CREATE TABLE IF NOT EXISTS mood_sessions (
      id                SERIAL PRIMARY KEY,
      user_id           INTEGER REFERENCES users(id) ON DELETE CASCADE,
      started_at        TIMESTAMP DEFAULT NOW(),
      completed_at      TIMESTAMP,
      body_scan         JSON,
      conversation      JSON,
      pattern_context   JSON,
      user_summary      TEXT,
      dominant_emotions JSON,
      duration_seconds  INTEGER,
      created_at        TIMESTAMP DEFAULT NOW()
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_mood_sessions_user ON mood_sessions(user_id, created_at DESC)`);

  // ── mood_checkins phase-2 columns ─────────────────────────────────────────
  await pool.query(`ALTER TABLE mood_checkins ADD COLUMN IF NOT EXISTS body_qualities JSON`);
  await pool.query(`ALTER TABLE mood_checkins ADD COLUMN IF NOT EXISTS body_description TEXT`);
  await pool.query(`ALTER TABLE mood_checkins ADD COLUMN IF NOT EXISTS is_surface BOOLEAN`);
  await pool.query(`ALTER TABLE mood_checkins ADD COLUMN IF NOT EXISTS check_in_type VARCHAR(10) DEFAULT 'quick'`);
  await pool.query(`ALTER TABLE mood_checkins ADD COLUMN IF NOT EXISTS inquiry_session_id INTEGER REFERENCES mood_sessions(id) ON DELETE SET NULL`);
  await pool.query(`
    DO $$ BEGIN
      ALTER TABLE mood_checkins
        ADD CONSTRAINT mood_checkins_check_in_type_check
        CHECK (check_in_type IN ('quick', 'inquiry'));
    EXCEPTION WHEN duplicate_object THEN NULL;
    END $$
  `);

  // ── News digest: token tracking ───────────────────────────────────────────
  await pool.query(`ALTER TABLE news_digests ADD COLUMN IF NOT EXISTS "totalTokens" INTEGER DEFAULT 0`);
  await pool.query(`ALTER TABLE news_digests ADD COLUMN IF NOT EXISTS "approxCostUsd" NUMERIC(10,6) DEFAULT 0`);

  // ── Clients: schema additions ─────────────────────────────────────────────
  await pool.query(`ALTER TABLE clients ADD COLUMN IF NOT EXISTS "clientType" VARCHAR(10) DEFAULT 'company'`);
  await pool.query(`ALTER TABLE projects ADD COLUMN IF NOT EXISTS "clientId" INTEGER REFERENCES clients(id) ON DELETE SET NULL`);
  await pool.query(`ALTER TABLE fin_invoices ADD COLUMN IF NOT EXISTS "clientRef" INTEGER REFERENCES clients(id) ON DELETE SET NULL`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_clients_user ON clients("userId")`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_client_contacts_client ON client_contacts("clientId")`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_client_touchpoints_client ON client_touchpoints("clientId")`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_projects_client ON projects("clientId")`);
  // Topic Research: the client and/or project a topic is for (its briefs and drafts inherit it). Here, after clients exists; deleting either only unlinks.
  await pool.query(`ALTER TABLE topic_research_topics ADD COLUMN IF NOT EXISTS "clientId" INTEGER REFERENCES clients(id) ON DELETE SET NULL`);
  await pool.query(`ALTER TABLE topic_research_topics ADD COLUMN IF NOT EXISTS "projectId" INTEGER REFERENCES projects(id) ON DELETE SET NULL`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_topic_research_topics_client ON topic_research_topics("clientId")`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_topic_research_topics_project ON topic_research_topics("projectId")`);
  // SERP Tracker: the CRM client a tracked site is for (optional; deleting the client only unlinks). Here, after clients exists.
  await pool.query(`ALTER TABLE serp_sites ADD COLUMN IF NOT EXISTS "clientId" INTEGER REFERENCES clients(id) ON DELETE SET NULL`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_serp_sites_client ON serp_sites("clientId")`);

  // ── CRM: audit log — records who created/edited/deleted a contact, deal,
  // touchpoint, or client, and what it looked like before/after. Added after
  // a user reported a contact vanishing with no way to tell whether it was
  // deleted or never saved. See server/utils/crmAudit.js.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS crm_audit_log (
      id           SERIAL PRIMARY KEY,
      "userId"     INTEGER REFERENCES users(id) ON DELETE SET NULL,
      "clientId"   INTEGER REFERENCES clients(id) ON DELETE CASCADE,
      "entityType" VARCHAR(20) NOT NULL CHECK ("entityType" IN ('contact','deal','touchpoint','client')),
      "entityId"   INTEGER,
      action       VARCHAR(10) NOT NULL CHECK (action IN ('create','update','delete')),
      before       JSONB,
      after        JSONB,
      "createdAt"  TIMESTAMP DEFAULT NOW()
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_crm_audit_client ON crm_audit_log("clientId", "createdAt" DESC)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_crm_audit_entity ON crm_audit_log("entityType", "entityId")`);

  // ── CRM: one-time backfill into client_interactions ─────────────────────
  // Runs once per environment (guarded by NOT EXISTS on client_interactions
  // having any rows) — migrates any pre-existing client_touchpoints rows and
  // any deal-stage/contact history already in crm_audit_log, so an
  // environment that had real CRM activity before this table existed
  // doesn't lose its timeline. Safe to leave in boot: a no-op once the table
  // has rows or on a fresh DB with nothing to migrate.
  await pool.query(`
    INSERT INTO client_interactions ("clientId", type, date, note, "contactId", "dealId", "createdAt")
    SELECT tp."clientId", tp.type, tp.date, tp.note, tp."contactId", tp."dealId", tp."createdAt"
    FROM client_touchpoints tp
    WHERE NOT EXISTS (SELECT 1 FROM client_interactions LIMIT 1)
  `);
  await pool.query(`
    INSERT INTO client_interactions ("clientId", "userId", type, date, title, "dealId", "createdAt")
    SELECT a."clientId", a."userId", 'deal_stage',
           a."createdAt"::date,
           CASE
             WHEN a.action = 'create' THEN 'Deal created: ' || COALESCE(a.after->>'title','')
             WHEN a.action = 'delete' THEN 'Deal deleted: ' || COALESCE(a.before->>'title','')
             ELSE COALESCE(a.after->>'title','Deal') || ': ' || COALESCE(a.before->>'stage','?') || ' -> ' || COALESCE(a.after->>'stage','?')
           END,
           a."entityId", a."createdAt"
    FROM crm_audit_log a
    WHERE a."entityType" = 'deal'
      AND (a.action IN ('create','delete') OR a.before->>'stage' IS DISTINCT FROM a.after->>'stage')
      AND NOT EXISTS (SELECT 1 FROM client_interactions WHERE type = 'deal_stage')
  `);
  await pool.query(`
    INSERT INTO client_interactions ("clientId", "userId", type, date, title, "contactId", "createdAt")
    SELECT a."clientId", a."userId", 'contact',
           a."createdAt"::date,
           CASE
             WHEN a.action = 'create' THEN 'Contact added: ' || COALESCE(a.after->>'name','')
             ELSE 'Contact removed: ' || COALESCE(a.before->>'name','')
           END,
           a."entityId", a."createdAt"
    FROM crm_audit_log a
    WHERE a."entityType" = 'contact' AND a.action IN ('create','delete')
      AND NOT EXISTS (SELECT 1 FROM client_interactions WHERE type = 'contact')
  `);

  // ── Mission statements: trigger to enforce single current per user ─────────
  await pool.query(`
    CREATE OR REPLACE FUNCTION enforce_single_current_mission()
    RETURNS TRIGGER AS $$
    BEGIN
      IF NEW.is_current = true THEN
        UPDATE mission_statements
          SET is_current = false
          WHERE user_id = NEW.user_id
            AND id != NEW.id
            AND is_current = true;
      END IF;
      RETURN NEW;
    END;
    $$ LANGUAGE plpgsql
  `);
  await pool.query(`
    DO $$ BEGIN
      CREATE TRIGGER maintain_current_mission
        BEFORE INSERT OR UPDATE ON mission_statements
        FOR EACH ROW EXECUTE FUNCTION enforce_single_current_mission();
    EXCEPTION WHEN duplicate_object THEN NULL;
    END $$
  `);

  // ── Mission statements: migrate existing from settings ────────────────────
  // For each user who has mission_statement in settings but no row in mission_statements,
  // insert it as version 1 (is_current = true).
  await pool.query(`
    INSERT INTO mission_statements (user_id, version_number, statement_text, is_current)
    SELECT s."userId", 1, s.value, true
    FROM settings s
    WHERE s.key = 'mission_statement'
      AND s.value IS NOT NULL
      AND s.value != ''
      AND NOT EXISTS (
        SELECT 1 FROM mission_statements m WHERE m.user_id = s."userId"
      )
  `);

  // ── Session summaries for project RAG ────────────────────────────────────
  await pool.query(`ALTER TABLE sessions ADD COLUMN IF NOT EXISTS "deletedAt" TIMESTAMPTZ`);
  await pool.query(`ALTER TABLE sessions ADD COLUMN IF NOT EXISTS summary TEXT`);
  try {
    await pool.query(`ALTER TABLE sessions ADD COLUMN IF NOT EXISTS "summaryEmbedding" vector(768)`);
  } catch (err) {
    console.warn('[db] Could not add summaryEmbedding column (pgvector may be missing):', err.message);
  }
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_sessions_deleted_at ON sessions("deletedAt")`);

  // ── Shares portfolio ──────────────────────────────────────────────────────
  await pool.query(`
    CREATE TABLE IF NOT EXISTS share_trades (
      id              SERIAL PRIMARY KEY,
      "userId"        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      symbol          TEXT NOT NULL,
      exchange        TEXT NOT NULL CHECK (exchange IN ('ASX', 'NYSE')),
      side            TEXT NOT NULL CHECK (side IN ('buy', 'sell')),
      quantity        NUMERIC(18, 6) NOT NULL CHECK (quantity > 0),
      "pricePerShare" NUMERIC(18, 6) NOT NULL CHECK ("pricePerShare" >= 0),
      currency        TEXT NOT NULL CHECK (currency IN ('AUD', 'USD')),
      "fxRateToAud"   NUMERIC(18, 8),
      "feesAud"       NUMERIC(18, 2) NOT NULL DEFAULT 0,
      "tradedAt"      TIMESTAMPTZ NOT NULL,
      notes           TEXT,
      "createdAt"     TIMESTAMPTZ DEFAULT NOW()
    )
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS share_cash_ledger (
      id          SERIAL PRIMARY KEY,
      "userId"    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      type        TEXT NOT NULL CHECK (type IN ('deposit', 'withdraw')),
      "amountAud" NUMERIC(18, 2) NOT NULL CHECK ("amountAud" > 0),
      note        TEXT,
      "createdAt" TIMESTAMPTZ DEFAULT NOW()
    )
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS share_portfolio_snapshots (
      id                  BIGSERIAL PRIMARY KEY,
      "userId"            INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      "totalValueAud"     NUMERIC(18, 2) NOT NULL,
      "holdingsValueAud"  NUMERIC(18, 2) NOT NULL,
      "cashAud"           NUMERIC(18, 2) NOT NULL,
      "costBasisAud"      NUMERIC(18, 2) NOT NULL,
      "recordedAt"        TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_share_portfolio_snapshots_user_time
      ON share_portfolio_snapshots ("userId", "recordedAt" DESC)
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS share_symbol_snapshots (
      id           BIGSERIAL PRIMARY KEY,
      "userId"     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      symbol       TEXT NOT NULL,
      "priceAud"   NUMERIC(18, 6) NOT NULL,
      "valueAud"   NUMERIC(18, 2) NOT NULL,
      quantity     NUMERIC(18, 6) NOT NULL,
      "recordedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_share_symbol_snapshots_user_sym_time
      ON share_symbol_snapshots ("userId", symbol, "recordedAt" DESC)
  `);

  // One close per index proxy (QQQ, SOXX, STW) per trading day, kept permanently: the
  // observation rows that also carry index moves are pruned (45 days by default), too short for beta.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS share_benchmark_closes (
      symbol            TEXT NOT NULL,
      "tradingDay"      DATE NOT NULL,
      currency          TEXT NOT NULL,
      "closeNative"     NUMERIC(18, 6) NOT NULL,
      "prevCloseNative" NUMERIC(18, 6),
      "usdAud"          NUMERIC(12, 6),
      "closeAud"        NUMERIC(18, 6),
      "recordedAt"      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (symbol, "tradingDay")
    )
  `);

  await pool.query(`
    DO $$
    BEGIN
      ALTER TABLE share_trades DROP CONSTRAINT IF EXISTS share_trades_exchange_check;
      ALTER TABLE share_trades
        ADD CONSTRAINT share_trades_exchange_check
        CHECK (exchange IN ('ASX', 'NYSE', 'NASDAQ'));
    EXCEPTION WHEN OTHERS THEN NULL;
    END $$
  `);

  // Statement upload/reconciliation — schema step only (chat history: "Shares
  // agent" statement-upload feature). Dividends/interest/fees previously had
  // no home at all (share_cash_ledger was deposit/withdraw only) — that gap
  // is fixed here regardless of whether the upload pipeline is built yet;
  // logging a dividend by hand works from this point on.
  await pool.query(`
    DO $$
    BEGIN
      ALTER TABLE share_cash_ledger DROP CONSTRAINT IF EXISTS share_cash_ledger_type_check;
      ALTER TABLE share_cash_ledger
        ADD CONSTRAINT share_cash_ledger_type_check
        CHECK (type IN ('deposit', 'withdraw', 'dividend', 'interest', 'fee'));
    EXCEPTION WHEN OTHERS THEN NULL;
    END $$
  `);
  // Dividend rows: amountAud is the NET cash received (computeCashFromActivity adds it to cash,
  // so it must stay net). Tax figures live alongside it — withholdingTaxAud here, plus
  // grossAud / withholdingRatePct / grossDerived / paidOn and the franking columns added
  // below (see server/services/sharesDividends.js for the full column semantics). Null for
  // interest/fee/deposit/withdraw rows.
  await pool.query(`ALTER TABLE share_cash_ledger ADD COLUMN IF NOT EXISTS "withholdingTaxAud" NUMERIC(18, 2)`);
  // Nullable, not required — a manual deposit/withdraw has no symbol. Set by
  // approveLine() for dividend/drp rows so a per-symbol income breakdown
  // doesn't have to parse the free-text "note" field (chat history: "board
  // view" of dividend income by holding).
  await pool.query(`ALTER TABLE share_cash_ledger ADD COLUMN IF NOT EXISTS symbol TEXT`);
  // Set only on rows created via a statement import — lets an import be
  // reverted (delete every row carrying its id) without touching manually
  // entered trades/cash lines. No FK yet (share_statement_imports created
  // below in the same migration pass, but keeping this decoupled — a
  // reverted/deleted import shouldn't cascade-orphan the ledger rows it
  // created; they just lose their provenance tag).
  await pool.query(`ALTER TABLE share_trades ADD COLUMN IF NOT EXISTS "sourceImportId" INTEGER`);
  await pool.query(`ALTER TABLE share_cash_ledger ADD COLUMN IF NOT EXISTS "sourceImportId" INTEGER`);

  // ── Dividend tax fields: gross / withholding / payment date / franking ──────────────────
  // All additive + nullable. amountAud stays NET (cash received).
  await pool.query(`ALTER TABLE share_cash_ledger ADD COLUMN IF NOT EXISTS "grossAud" NUMERIC(18, 2)`);
  await pool.query(`ALTER TABLE share_cash_ledger ADD COLUMN IF NOT EXISTS "withholdingRatePct" NUMERIC(5, 2)`);
  // TRUE = gross was calculated from net (CMC statements show net only); FALSE = read from a
  // statement or typed in by the user.
  await pool.query(`ALTER TABLE share_cash_ledger ADD COLUMN IF NOT EXISTS "grossDerived" BOOLEAN NOT NULL DEFAULT FALSE`);
  // Payment date. Dividends previously had no date of their own — every summary used createdAt
  // (the moment the line was approved), which puts a late-imported dividend in the wrong
  // financial year. NULL falls back to createdAt.
  await pool.query(`ALTER TABLE share_cash_ledger ADD COLUMN IF NOT EXISTS "paidOn" DATE`);
  // Franking (ASX dividends). Columns only — no screen or calculation uses them yet, so an ASX
  // holding later doesn't need a schema change.
  await pool.query(`ALTER TABLE share_cash_ledger ADD COLUMN IF NOT EXISTS "frankedAmountAud" NUMERIC(18, 2)`);
  await pool.query(`ALTER TABLE share_cash_ledger ADD COLUMN IF NOT EXISTS "frankingCreditAud" NUMERIC(18, 2)`);
  await pool.query(`ALTER TABLE share_cash_ledger ADD COLUMN IF NOT EXISTS "frankingPercent" NUMERIC(5, 2)`);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS share_statement_imports (
      id            SERIAL PRIMARY KEY,
      "userId"      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      filename      TEXT NOT NULL,
      "brokerHint"  TEXT,
      "periodStart" DATE,
      "periodEnd"   DATE,
      status        TEXT NOT NULL DEFAULT 'pending'
                    CHECK (status IN ('pending', 'reviewing', 'applied', 'reverted')),
      "uploadedAt"  TIMESTAMPTZ DEFAULT NOW()
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_share_statement_imports_user ON share_statement_imports("userId")`);

  // One row per extracted line, before anything touches share_trades/
  // share_cash_ledger — the review-queue gate (docs/shares-statement-import.md
  // once the pipeline itself is built). "drp" is its own lineType since a
  // dividend-reinvestment line is both a dividend AND a trade at once.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS share_statement_lines (
      id              SERIAL PRIMARY KEY,
      "importId"      INTEGER NOT NULL REFERENCES share_statement_imports(id) ON DELETE CASCADE,
      "userId"        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      "lineType"      TEXT NOT NULL CHECK ("lineType" IN ('trade', 'dividend', 'interest', 'fee', 'drp', 'cash_balance', 'fx')),
      "parsedFields"  JSONB NOT NULL DEFAULT '{}',
      "dedupHash"     TEXT,
      "matchStatus"   TEXT NOT NULL DEFAULT 'needs_review'
                      CHECK ("matchStatus" IN ('needs_review', 'matches_existing', 'new', 'conflict', 'possible_correction', 'skipped_duplicate')),
      "matchedTradeId"  INTEGER,
      "matchedLedgerId" INTEGER,
      "createdAt"     TIMESTAMPTZ DEFAULT NOW()
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_share_statement_lines_import ON share_statement_lines("importId")`);
  // Dedup check (chat history: same line across two overlapping/re-uploaded
  // statements must never both reach the queue as "new") scans this per user.
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_share_statement_lines_dedup ON share_statement_lines("userId", "dedupHash")`);
  // matchStatus is the system's automatic triage (set once, at extraction
  // time); reviewDecision is the human verdict on that line (set by the
  // review-queue UI) — kept as two separate fields rather than overloading
  // matchStatus, since "the system found no existing match" and "the user
  // approved it" are different facts that shouldn't share one column.
  await pool.query(`ALTER TABLE share_statement_lines ADD COLUMN IF NOT EXISTS "reviewDecision" TEXT NOT NULL DEFAULT 'pending'`);
  await pool.query(`
    DO $$
    BEGIN
      ALTER TABLE share_statement_lines DROP CONSTRAINT IF EXISTS share_statement_lines_review_decision_check;
      ALTER TABLE share_statement_lines
        ADD CONSTRAINT share_statement_lines_review_decision_check
        CHECK ("reviewDecision" IN ('pending', 'approved', 'rejected'));
    EXCEPTION WHEN OTHERS THEN NULL;
    END $$
  `);
  await pool.query(`ALTER TABLE share_statement_lines ADD COLUMN IF NOT EXISTS "appliedAt" TIMESTAMPTZ`);
  // DRP pairing: a drp line's parsedFields carries both the dividend cash
  // amount and the reinvestment trade fields; on approval two rows get
  // written (one cash_ledger, one trade) sharing this line's id as a link
  // back, not a second share_statement_lines row.
  await pool.query(`ALTER TABLE share_trades ADD COLUMN IF NOT EXISTS "sourceStatementLineId" INTEGER`);
  await pool.query(`ALTER TABLE share_cash_ledger ADD COLUMN IF NOT EXISTS "sourceStatementLineId" INTEGER`);

  // Backfills for the dividend tax columns above. Both are idempotent (they only touch rows
  // still NULL) and per-row fault tolerant (one bad row can never abort boot).
  // 1) paidOn from the statement line the dividend was approved from (its parsedFields.date).
  await pool.query(`
    DO $$
    DECLARE r RECORD;
    BEGIN
      FOR r IN
        SELECT l.id, s."parsedFields"->>'date' AS d
        FROM share_cash_ledger l
        JOIN share_statement_lines s ON s.id = l."sourceStatementLineId"
        WHERE l."paidOn" IS NULL AND s."parsedFields"->>'date' ~ '^\\d{4}-\\d{2}-\\d{2}$'
      LOOP
        BEGIN
          UPDATE share_cash_ledger SET "paidOn" = r.d::date WHERE id = r.id;
        EXCEPTION WHEN OTHERS THEN NULL;
        END;
      END LOOP;
    END $$
  `);
  // 2) Gross-up existing net-only dividends: US-listed (per the user's own trade history) at the
  //    user's shares_us_withholding_pct setting (default 15), ASX at 0%. Flagged grossDerived.
  //    Symbols we can't place on an exchange are left alone rather than guessed.
  await pool.query(`
    DO $$
    DECLARE r RECORD; ex TEXT; rate NUMERIC; gross NUMERIC;
    BEGIN
      FOR r IN
        SELECT id, "userId", symbol, "amountAud" FROM share_cash_ledger
        WHERE type = 'dividend' AND "grossAud" IS NULL AND "withholdingTaxAud" IS NULL AND symbol IS NOT NULL
      LOOP
        BEGIN
          SELECT exchange INTO ex FROM share_trades
            WHERE "userId" = r."userId" AND symbol = r.symbol ORDER BY "tradedAt" DESC LIMIT 1;
          IF ex IS NULL THEN CONTINUE; END IF;
          IF ex IN ('NYSE', 'NASDAQ') THEN
            SELECT NULLIF(regexp_replace(value, '[^0-9.]', '', 'g'), '')::numeric INTO rate
              FROM settings WHERE "userId" = r."userId" AND key = 'shares_us_withholding_pct';
            rate := COALESCE(rate, 15);
          ELSE
            rate := 0;
          END IF;
          IF rate < 0 OR rate >= 100 THEN CONTINUE; END IF;
          gross := ROUND(r."amountAud" / (1 - rate / 100), 2);
          UPDATE share_cash_ledger
            SET "grossAud" = gross, "withholdingTaxAud" = gross - r."amountAud",
                "withholdingRatePct" = rate, "grossDerived" = TRUE
            WHERE id = r.id;
        EXCEPTION WHEN OTHERS THEN NULL;
        END;
      END LOOP;
    END $$
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS share_news_briefings (
      id               BIGSERIAL PRIMARY KEY,
      "userId"         INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      date             DATE NOT NULL,
      symbol           TEXT,
      exchange         TEXT,
      content          TEXT NOT NULL,
      signal           TEXT CHECK (signal IN ('bullish', 'bearish', 'watch', 'neutral')),
      headlines        JSONB DEFAULT '[]',
      "priceChangePct" NUMERIC(8, 4),
      "createdAt"      TIMESTAMPTZ DEFAULT NOW(),
      type             TEXT NOT NULL DEFAULT 'daily'
    )
  `);
  // Add type column to existing tables (idempotent)
  await pool.query(`
    DO $$ BEGIN
      ALTER TABLE share_news_briefings ADD COLUMN IF NOT EXISTS type TEXT NOT NULL DEFAULT 'daily';
    EXCEPTION WHEN OTHERS THEN NULL; END $$
  `);
  // Drop old unique index (didn't include type) and recreate with type included
  // This is a one-time migration — old index disappears on first boot after deploy
  await pool.query(`DROP INDEX IF EXISTS idx_share_news_user_date_sym`);
  await pool.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_share_news_user_date_sym_v2
      ON share_news_briefings ("userId", date, COALESCE(symbol, ''), COALESCE(exchange, ''), type)
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_share_news_user_date
      ON share_news_briefings ("userId", date DESC)
  `);
  // One-off cleanup, safe to repeat: before 2026-11-25 a parser bug saved some 30-day reviews with nothing in them
  // (no overview, no stocks, no assessment). Only rows empty in all three are removed; the fix stops new ones.
  {
    const { rowCount } = await pool.query(`
      DELETE FROM share_news_briefings
      WHERE type = 'monthly_summary'
        AND btrim(coalesce(content, '')) = ''
        AND coalesce(jsonb_array_length(CASE WHEN jsonb_typeof(headlines->'stocks') = 'array' THEN headlines->'stocks' END), 0) = 0
        AND btrim(coalesce(headlines->>'adviceQuality', '')) = ''
    `);
    if (rowCount) console.log(`[db] removed ${rowCount} empty Shares monthly review(s)`);
  }

  await pool.query(`
    CREATE TABLE IF NOT EXISTS share_qa (
      id          SERIAL PRIMARY KEY,
      "userId"    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      question    TEXT NOT NULL,
      answer      TEXT NOT NULL,
      model       TEXT,
      "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_share_qa_user_created
      ON share_qa ("userId", "createdAt" DESC)
  `);

  // ── Admin changelog (docs/changelog.md): what each commit did. Global (not per user), admin-only; seeded from server/config/changelogEntries.json
  await pool.query(`
    CREATE TABLE IF NOT EXISTS changelog_entries (
      id              SERIAL PRIMARY KEY,
      commit          TEXT NOT NULL UNIQUE,
      "fullHash"      TEXT,
      "committedAt"   TIMESTAMPTZ NOT NULL,
      author          TEXT,
      subject         TEXT NOT NULL,
      area            TEXT NOT NULL DEFAULT '',
      goal            TEXT NOT NULL DEFAULT '',
      "whatChanged"   TEXT NOT NULL DEFAULT '',
      "filesImpacted" JSONB NOT NULL DEFAULT '[]',
      benefit         TEXT NOT NULL DEFAULT '',
      concerns        TEXT NOT NULL DEFAULT '',
      "filesChanged"  INTEGER,
      insertions      INTEGER,
      deletions       INTEGER,
      "createdAt"     TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_changelog_committed ON changelog_entries ("committedAt" DESC)`);
  try { await require('./services/changelog').seedChangelog(); } catch (err) { console.warn('[changelog] seed skipped:', err.message); }
  // a newly shipped tool goes into the admin's saved menu layout once, next to its neighbour (services/navSeed.js)
  try { await require('./services/navSeed').seedNavItems(pool); } catch (err) { console.warn('[navSeed] skipped:', err.message); }

  // ── Ponytail report (admin; docs/ponytail-report.md) ──────────────────────
  // The Ponytail plugin in Claude Code posts one task row per turn with a Bearer key. Only the key's SHA-256 is stored (shown once).
  await pool.query(`
    CREATE TABLE IF NOT EXISTS ponytail_tokens (
      id           SERIAL PRIMARY KEY,
      "userId"     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      label        TEXT NOT NULL,
      "tokenHash"  TEXT NOT NULL UNIQUE,
      prefix       TEXT NOT NULL,
      last4        TEXT NOT NULL,
      "createdAt"  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      "lastUsedAt" TIMESTAMPTZ,
      "revokedAt"  TIMESTAMPTZ
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_ponytail_tokens_user ON ponytail_tokens("userId")`);
  // One row per Ponytail task (a session, or the part after a /clear), replaced on every turn. source: 'webhook' rows are never
  // overwritten by a CSV import ('csv' rows have no token split, session or last turn).
  await pool.query(`
    CREATE TABLE IF NOT EXISTS ponytail_tasks (
      id                 SERIAL PRIMARY KEY,
      "userId"           INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      key                TEXT NOT NULL,
      started            TIMESTAMPTZ NOT NULL,
      project            TEXT NOT NULL DEFAULT '',
      name               TEXT NOT NULL DEFAULT '',
      session            TEXT,
      level              TEXT NOT NULL DEFAULT '',
      model              TEXT NOT NULL DEFAULT '',
      cost               NUMERIC NOT NULL DEFAULT 0,
      "lastTurn"         NUMERIC,
      turns              INTEGER NOT NULL DEFAULT 0,
      "agentMs"          BIGINT NOT NULL DEFAULT 0,
      "tokensInput"      BIGINT NOT NULL DEFAULT 0,
      "tokensOutput"     BIGINT NOT NULL DEFAULT 0,
      "tokensCacheRead"  BIGINT NOT NULL DEFAULT 0,
      "tokensCacheWrite" BIGINT NOT NULL DEFAULT 0,
      reuse              INTEGER,
      reused             INTEGER NOT NULL DEFAULT 0,
      created            INTEGER NOT NULL DEFAULT 0,
      "callersOpen"      INTEGER NOT NULL DEFAULT 0,
      tests              TEXT NOT NULL DEFAULT '',
      source             TEXT NOT NULL DEFAULT 'webhook',
      "updatesReceived"  INTEGER NOT NULL DEFAULT 1,
      "firstSeenAt"      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      "lastSeenAt"       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE ("userId", key)
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_ponytail_tasks_user_started ON ponytail_tasks("userId", started DESC)`);

  // ── Shares thesis journal (docs/shares-thesis.md) ─────────────────────────
  await pool.query(`
    CREATE TABLE IF NOT EXISTS share_theses (
      id            SERIAL PRIMARY KEY,
      "userId"      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      symbol        TEXT NOT NULL,
      exchange      TEXT NOT NULL DEFAULT '',
      thesis        TEXT NOT NULL DEFAULT '',
      assumptions   JSONB NOT NULL DEFAULT '[]',
      "redLines"    JSONB NOT NULL DEFAULT '[]',
      anchors       JSONB NOT NULL DEFAULT '{}',
      mirror        TEXT NOT NULL DEFAULT '',
      "createdAt"   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      "updatedAt"   TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS uq_share_theses_holding
      ON share_theses ("userId", symbol, exchange)
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS share_thesis_checks (
      id            SERIAL PRIMARY KEY,
      "thesisId"    INTEGER NOT NULL REFERENCES share_theses(id) ON DELETE CASCADE,
      "userId"      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      verdict       TEXT NOT NULL,
      "healthScore" INTEGER,
      ratings       JSONB NOT NULL DEFAULT '[]',
      "redLineHits" JSONB NOT NULL DEFAULT '[]',
      drift         JSONB NOT NULL DEFAULT '[]',
      summary       TEXT NOT NULL DEFAULT '',
      "watchNext"   TEXT NOT NULL DEFAULT '',
      "thesisSnapshot" JSONB NOT NULL DEFAULT '{}',
      model         TEXT,
      "createdAt"   TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_share_thesis_checks_thesis
      ON share_thesis_checks ("thesisId", "createdAt" DESC)
  `);
  // Revisions: share_theses holds the current revision; "Save as new revision" archives the old one here first.
  await pool.query(`ALTER TABLE share_theses ADD COLUMN IF NOT EXISTS revision INTEGER NOT NULL DEFAULT 1`);
  await pool.query(`ALTER TABLE share_theses ADD COLUMN IF NOT EXISTS "revisionNote" TEXT NOT NULL DEFAULT ''`);
  await pool.query(`ALTER TABLE share_thesis_checks ADD COLUMN IF NOT EXISTS feedback TEXT NOT NULL DEFAULT ''`);
  await pool.query(`ALTER TABLE share_thesis_checks ADD COLUMN IF NOT EXISTS revision INTEGER`);
  await pool.query(`ALTER TABLE share_thesis_checks ADD COLUMN IF NOT EXISTS "bearCase" TEXT NOT NULL DEFAULT ''`);
  await pool.query(`ALTER TABLE share_thesis_checks ADD COLUMN IF NOT EXISTS "bullCase" TEXT NOT NULL DEFAULT ''`);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS share_thesis_revisions (
      id            SERIAL PRIMARY KEY,
      "thesisId"    INTEGER NOT NULL REFERENCES share_theses(id) ON DELETE CASCADE,
      "userId"      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      revision      INTEGER NOT NULL,
      thesis        TEXT NOT NULL DEFAULT '',
      assumptions   JSONB NOT NULL DEFAULT '[]',
      "redLines"    JSONB NOT NULL DEFAULT '[]',
      anchors       JSONB NOT NULL DEFAULT '{}',
      mirror        TEXT NOT NULL DEFAULT '',
      note          TEXT NOT NULL DEFAULT '',
      "createdAt"   TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_share_thesis_revisions_thesis
      ON share_thesis_revisions ("thesisId", revision DESC)
  `);
  // Signal scorecard: each directional call (news signal, thesis verdict) with the price then, scored at 30 and 90 days.
  // s30/s90: pending | scored | no-price. ret/bench are fractions (0.05 = +5%). See docs/shares-scorecard.md.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS share_signal_calls (
      id            BIGSERIAL PRIMARY KEY,
      "userId"      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      source        TEXT NOT NULL,
      symbol        TEXT NOT NULL,
      exchange      TEXT NOT NULL DEFAULT '',
      "calledOn"    DATE NOT NULL,
      call          TEXT NOT NULL,
      "priceAud"    NUMERIC(18, 6) NOT NULL,
      "benchSymbol" TEXT,
      "benchAud"    NUMERIC(18, 6),
      ret30         NUMERIC(12, 6),
      bench30       NUMERIC(12, 6),
      s30           TEXT NOT NULL DEFAULT 'pending',
      ret90         NUMERIC(12, 6),
      bench90       NUMERIC(12, 6),
      s90           TEXT NOT NULL DEFAULT 'pending',
      "createdAt"   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE ("userId", source, symbol, exchange, "calledOn")
    )
  `);
  // Watchlist (docs/shares-watchlist.md): companies being researched but not held, each with dated research reports.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS share_watchlist (
      id            SERIAL PRIMARY KEY,
      "userId"      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      symbol        TEXT NOT NULL,
      exchange      TEXT NOT NULL,
      name          TEXT NOT NULL DEFAULT '',
      note          TEXT NOT NULL DEFAULT '',
      "createdAt"   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE ("userId", symbol, exchange)
    )
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS share_research_reports (
      id            SERIAL PRIMARY KEY,
      "watchId"     INTEGER NOT NULL REFERENCES share_watchlist(id) ON DELETE CASCADE,
      "userId"      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      markdown      TEXT NOT NULL DEFAULT '',
      sources       JSONB NOT NULL DEFAULT '[]',
      "priceAtReport" TEXT NOT NULL DEFAULT '',
      model         TEXT,
      "createdAt"   TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  // evidence: the quote and Finnhub figures at report time; structured: the validated data the visual report draws (null = prose only).
  await pool.query(`ALTER TABLE share_research_reports ADD COLUMN IF NOT EXISTS evidence JSONB`);
  await pool.query(`ALTER TABLE share_research_reports ADD COLUMN IF NOT EXISTS structured JSONB`);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_share_research_reports_watch
      ON share_research_reports ("watchId", "createdAt" DESC)
  `);

  // US shares booked as NYSE before NASDAQ was an option (seen 2026-11-28: AAPL, ASML, EQIX, GOOG, NVDA, INTC), relabelled
  // NASDAQ in every table that stores the exchange and in the high-water-mark keys ("SYM:EX"). Idempotent; a row that would
  // collide with an existing NASDAQ row is left as it is. Quotes are unaffected (Finnhub takes the symbol alone).
  await pool.query(`
    DO $$
    DECLARE
      syms TEXT[] := ARRAY['AAPL','ASML','EQIX','GOOG','GOOGL','NVDA','INTC','MSFT','AMZN','META','TSLA','AVGO','AMD','QCOM','NFLX','ADBE','CSCO','COST','PEP','AMAT','MU','LRCX','KLAC'];
      s TEXT;
    BEGIN
      UPDATE share_trades SET exchange = 'NASDAQ' WHERE exchange = 'NYSE' AND symbol = ANY(syms);
      UPDATE share_signal_calls t SET exchange = 'NASDAQ' WHERE exchange = 'NYSE' AND symbol = ANY(syms)
        AND NOT EXISTS (SELECT 1 FROM share_signal_calls o WHERE o."userId" = t."userId" AND o.source = t.source
          AND o.symbol = t.symbol AND o.exchange = 'NASDAQ' AND o."calledOn" = t."calledOn");
      UPDATE share_news_briefings t SET exchange = 'NASDAQ' WHERE exchange = 'NYSE' AND symbol = ANY(syms)
        AND NOT EXISTS (SELECT 1 FROM share_news_briefings o WHERE o."userId" = t."userId" AND o.date = t.date
          AND o.symbol = t.symbol AND o.exchange = 'NASDAQ' AND o.type = t.type);
      UPDATE share_theses t SET exchange = 'NASDAQ' WHERE exchange = 'NYSE' AND symbol = ANY(syms)
        AND NOT EXISTS (SELECT 1 FROM share_theses o WHERE o."userId" = t."userId" AND o.symbol = t.symbol AND o.exchange = 'NASDAQ');
      UPDATE share_watchlist t SET exchange = 'NASDAQ' WHERE exchange = 'NYSE' AND symbol = ANY(syms)
        AND NOT EXISTS (SELECT 1 FROM share_watchlist o WHERE o."userId" = t."userId" AND o.symbol = t.symbol AND o.exchange = 'NASDAQ');
      FOREACH s IN ARRAY syms LOOP
        UPDATE settings SET value = replace(value, '"' || s || ':NYSE"', '"' || s || ':NASDAQ"')
          WHERE key = 'shares_high_water_marks' AND value LIKE '%"' || s || ':NYSE"%' AND value NOT LIKE '%"' || s || ':NASDAQ"%';
      END LOOP;
    EXCEPTION WHEN OTHERS THEN RAISE WARNING 'NYSE to NASDAQ relabel skipped: %', SQLERRM;
    END $$
  `);

  // ── Precious metals ───────────────────────────────────────────────────────
  await pool.query(`
    CREATE TABLE IF NOT EXISTS metal_purchases (
      id              SERIAL PRIMARY KEY,
      "userId"        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      metal           TEXT NOT NULL DEFAULT 'XAU',
      description     TEXT,
      "weightOz"      NUMERIC(12, 4) NOT NULL,
      "paidAud"       NUMERIC(18, 2) NOT NULL,
      "spotAudPerOz"  NUMERIC(18, 4),
      "purchasedAt"   DATE NOT NULL DEFAULT CURRENT_DATE,
      notes           TEXT,
      "createdAt"     TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS metal_spot_snapshots (
      id           BIGSERIAL PRIMARY KEY,
      metal        TEXT NOT NULL DEFAULT 'XAU',
      "audPerOz"   NUMERIC(18, 4) NOT NULL,
      "recordedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_metal_spot_snapshots_metal_time
      ON metal_spot_snapshots (metal, "recordedAt" DESC)
  `);

  // ── YouTube ───────────────────────────────────────────────────────────────
  await pool.query(`
    CREATE TABLE IF NOT EXISTS youtube_search_history (
      id            SERIAL PRIMARY KEY,
      "userId"      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      query         TEXT NOT NULL,
      filters       JSONB NOT NULL DEFAULT '{}',
      "resultCount" INTEGER NOT NULL DEFAULT 0,
      "createdAt"   TIMESTAMPTZ DEFAULT NOW()
    )
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_youtube_search_history_user
      ON youtube_search_history ("userId", "createdAt" DESC)
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS youtube_favourites (
      id            SERIAL PRIMARY KEY,
      "userId"      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      "videoId"     TEXT NOT NULL,
      title         TEXT NOT NULL,
      channel       TEXT,
      thumbnail     TEXT,
      duration      TEXT,
      "viewCount"   TEXT,
      "publishedAt" TIMESTAMPTZ,
      "createdAt"   TIMESTAMPTZ DEFAULT NOW()
    )
  `);
  await pool.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS uq_youtube_favourites_user_video
      ON youtube_favourites ("userId", "videoId")
  `);
  // A category (one, free text) and tags (same rule as note tags) on a saved video. See services/youtubeLabels.js.
  await pool.query(`ALTER TABLE youtube_favourites ADD COLUMN IF NOT EXISTS category TEXT NOT NULL DEFAULT ''`);
  await pool.query(`ALTER TABLE youtube_favourites ADD COLUMN IF NOT EXISTS tags TEXT[] NOT NULL DEFAULT '{}'`);
  // Which note was made for a video with "Create note", so the button can become "Open note". No foreign key on purpose: the route joins to notes, so a
  // note deleted to the recycle bin drops out (the button returns to Create note) and comes back by itself if the note is restored.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS youtube_video_notes (
      "userId"    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      "videoId"   TEXT NOT NULL,
      "noteId"    INTEGER NOT NULL,
      "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY ("userId", "videoId")
    )
  `);
  // The caption text of a SAVED video, kept so the Favourites search can look inside transcripts (segments = [{ start, text }]). AI-written transcripts
  // live in youtube_transcripts and are searched there. Rows go when the video is removed from the favourites.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS youtube_caption_segments (
      "userId"    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      "videoId"   TEXT NOT NULL,
      language    TEXT NOT NULL DEFAULT '',
      segments    JSONB NOT NULL,
      "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY ("userId", "videoId")
    )
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS youtube_saved_lists (
      id            SERIAL PRIMARY KEY,
      "userId"      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title         TEXT NOT NULL,
      "createdAt"   TIMESTAMPTZ DEFAULT NOW()
    )
  `);
  // What the list was collected for, written when it is saved.
  await pool.query(`ALTER TABLE youtube_saved_lists ADD COLUMN IF NOT EXISTS purpose TEXT`);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_youtube_saved_lists_user
      ON youtube_saved_lists ("userId", "createdAt" DESC)
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS youtube_saved_list_items (
      id            SERIAL PRIMARY KEY,
      "listId"      INTEGER NOT NULL REFERENCES youtube_saved_lists(id) ON DELETE CASCADE,
      "videoId"     TEXT NOT NULL,
      title         TEXT NOT NULL,
      channel       TEXT,
      thumbnail     TEXT,
      duration      TEXT,
      "viewCount"   TEXT,
      "publishedAt" TIMESTAMPTZ,
      position      INTEGER NOT NULL DEFAULT 0,
      "createdAt"   TIMESTAMPTZ DEFAULT NOW()
    )
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_youtube_saved_list_items_list
      ON youtube_saved_list_items ("listId", position)
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS youtube_watch_history (
      id            SERIAL PRIMARY KEY,
      "userId"      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      "videoId"     TEXT NOT NULL,
      title         TEXT NOT NULL,
      channel       TEXT,
      thumbnail     TEXT,
      duration      TEXT,
      "viewCount"   TEXT,
      "publishedAt" TIMESTAMPTZ,
      "watchedAt"   TIMESTAMPTZ DEFAULT NOW()
    )
  `);
  await pool.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS uq_youtube_watch_history_user_video
      ON youtube_watch_history ("userId", "videoId")
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_youtube_watch_history_user
      ON youtube_watch_history ("userId", "watchedAt" DESC)
  `);

  // YouTube Data API answers cached for a few hours, and the day's quota use (services/youtubeApi.js). API data is deleted after 7 days.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS youtube_api_cache (
      key         TEXT PRIMARY KEY,
      payload     JSONB NOT NULL,
      "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_youtube_api_cache_created ON youtube_api_cache ("createdAt")`);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS youtube_quota (
      day   DATE PRIMARY KEY,
      units INTEGER NOT NULL DEFAULT 0
    )
  `);
  // Channels and searches a person follows, and the videos a check found (seenAt null = not looked at yet). Videos are deleted after 30 days.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS youtube_follows (
      id              SERIAL PRIMARY KEY,
      "userId"        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      kind            TEXT NOT NULL CHECK (kind IN ('channel','search')),
      "channelId"     TEXT,
      "channelTitle"  TEXT,
      query           TEXT,
      "sortOrder"     TEXT,
      duration        TEXT,
      "createdAt"     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      "lastCheckedAt" TIMESTAMPTZ,
      "lastError"     TEXT
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_youtube_follows_user ON youtube_follows ("userId")`);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS youtube_follow_videos (
      "followId"    INTEGER NOT NULL REFERENCES youtube_follows(id) ON DELETE CASCADE,
      "videoId"     TEXT NOT NULL,
      title         TEXT NOT NULL,
      channel       TEXT,
      thumbnail     TEXT,
      "publishedAt" TIMESTAMPTZ,
      "seenAt"      TIMESTAMPTZ,
      "createdAt"   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY ("followId", "videoId")
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_youtube_follow_videos_unseen ON youtube_follow_videos ("followId") WHERE "seenAt" IS NULL`);
  // A transcript written by AI (Gemini watching the video) for a video that has no captions, kept per person and video so it is paid for once and
  // used everywhere captions would be. Segments are [{ start, dur, text }] in seconds.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS youtube_transcripts (
      "userId"      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      "videoId"     TEXT NOT NULL,
      title         TEXT,
      segments      JSONB NOT NULL,
      language      TEXT NOT NULL DEFAULT '',
      source        TEXT NOT NULL DEFAULT 'gemini',
      model         TEXT,
      "durationSec" INTEGER NOT NULL DEFAULT 0,
      "costUsd"     NUMERIC(10,5) NOT NULL DEFAULT 0,
      "createdAt"   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY ("userId", "videoId")
    )
  `);
  // The AI's notes on a video (summary, key points, chapters, to-dos, quotes), one per person, video and caption language, so they are
  // paid for once. Written by the model from the captions; see services/youtubeInsights.js.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS youtube_video_insights (
      "userId"       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      "videoId"      TEXT NOT NULL,
      "languageCode" TEXT NOT NULL DEFAULT '',
      title          TEXT,
      insights       JSONB NOT NULL,
      model          TEXT,
      truncated      BOOLEAN NOT NULL DEFAULT FALSE,
      "coveredSec"   INTEGER NOT NULL DEFAULT 0,
      "createdAt"    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY ("userId", "videoId", "languageCode")
    )
  `);

  // The bullet list of a video's main points, written by Gemini from the transcript (captions, or the one Gemini wrote) and kept with it:
  // one per person and video. See services/youtubeMainPoints.js.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS youtube_main_points (
      "userId"    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      "videoId"   TEXT NOT NULL,
      title       TEXT,
      points      JSONB NOT NULL,
      model       TEXT,
      truncated   BOOLEAN NOT NULL DEFAULT FALSE,
      "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY ("userId", "videoId")
    )
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS gmail_classifications (
      "userId"        TEXT NOT NULL,
      "threadId"      TEXT NOT NULL,
      "lastMessageId" TEXT NOT NULL,
      category        TEXT NOT NULL DEFAULT 'fyi',
      "oneLine"       TEXT,
      "classifiedAt"  TIMESTAMPTZ DEFAULT NOW(),
      PRIMARY KEY ("userId", "threadId")
    )
  `);
  await pool.query(`ALTER TABLE gmail_classifications ADD COLUMN IF NOT EXISTS actioned BOOLEAN DEFAULT FALSE`);
  await pool.query(`ALTER TABLE gmail_classifications ADD COLUMN IF NOT EXISTS "isExpense" BOOLEAN`);
  await pool.query(`ALTER TABLE gmail_classifications ADD COLUMN IF NOT EXISTS acknowledged BOOLEAN DEFAULT FALSE`);
  // Force re-classify rows without isExpense so LLM re-evaluates them with the new field
  await pool.query(`UPDATE gmail_classifications SET "lastMessageId" = '' WHERE "isExpense" IS NULL`);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS product_scout_runs (
      id          SERIAL PRIMARY KEY,
      "userId"    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      query       TEXT NOT NULL,
      result      JSONB NOT NULL,
      "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_product_scout_runs_user_time
      ON product_scout_runs ("userId", "createdAt" DESC)
  `);

  // Saved qualification proforma runs — client name + inputs so a broker can
  // pause a file review and resume it later, and browse/delete past runs.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS property_scenario_proformas (
      id           SERIAL PRIMARY KEY,
      "userId"     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      "clientName" TEXT NOT NULL DEFAULT '',
      inputs       JSONB NOT NULL,
      result       JSONB,
      checklist    JSONB,
      "checklistPct" INTEGER,
      "createdAt"  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      "updatedAt"  TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_property_scenario_proformas_user_time
      ON property_scenario_proformas ("userId", "updatedAt" DESC)
  `);
  // Added after initial ship — ALTER for rows created before checklist persistence existed.
  await pool.query(`ALTER TABLE property_scenario_proformas ADD COLUMN IF NOT EXISTS checklist JSONB`);
  await pool.query(`ALTER TABLE property_scenario_proformas ADD COLUMN IF NOT EXISTS "checklistPct" INTEGER`);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS seo_projects (
      id              SERIAL PRIMARY KEY,
      "userId"        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name            TEXT NOT NULL DEFAULT 'Untitled',
      url             TEXT NOT NULL,
      notes           TEXT NOT NULL DEFAULT '',
      "siteSnapshot"  JSONB NOT NULL DEFAULT '{}',
      "createdAt"     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      "updatedAt"     TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_seo_projects_user_updated
      ON seo_projects ("userId", "updatedAt" DESC)
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS seo_artifacts (
      id              SERIAL PRIMARY KEY,
      "projectId"     INTEGER NOT NULL REFERENCES seo_projects(id) ON DELETE CASCADE,
      "userId"        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      kind            TEXT NOT NULL,
      payload         JSONB NOT NULL DEFAULT '{}',
      "createdAt"     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      "updatedAt"     TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_seo_artifacts_project_kind
      ON seo_artifacts ("projectId", kind, "updatedAt" DESC)
  `);
  await pool.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_seo_artifacts_one_kind
      ON seo_artifacts ("projectId", kind)
  `);
  await pool.query(`ALTER TABLE seo_projects ADD COLUMN IF NOT EXISTS offer TEXT NOT NULL DEFAULT ''`);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS seo_audits (
      id              SERIAL PRIMARY KEY,
      "userId"        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name            TEXT NOT NULL DEFAULT 'Untitled',
      url             TEXT NOT NULL,
      score           INTEGER NOT NULL DEFAULT 0,
      summary         TEXT NOT NULL DEFAULT '',
      snapshot        JSONB NOT NULL DEFAULT '{}',
      report          JSONB NOT NULL DEFAULT '{}',
      "createdAt"     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      "updatedAt"     TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_seo_audits_user_updated
      ON seo_audits ("userId", "updatedAt" DESC)
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS html_audits (
      id              SERIAL PRIMARY KEY,
      "userId"        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name            TEXT NOT NULL DEFAULT 'Untitled',
      url             TEXT NOT NULL,
      score           INTEGER NOT NULL DEFAULT 0,
      summary         TEXT NOT NULL DEFAULT '',
      strategy        TEXT NOT NULL DEFAULT 'mobile',
      report          JSONB NOT NULL DEFAULT '{}',
      "createdAt"     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      "updatedAt"     TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_html_audits_user_updated
      ON html_audits ("userId", "updatedAt" DESC)
  `);
  // Page speed Actions tab: which actions are done, per device. { mobile: { <actionKey>: { done, doneAt, note } }, desktop: {...} }
  await pool.query(`ALTER TABLE html_audits ADD COLUMN IF NOT EXISTS "actionsDone" JSONB NOT NULL DEFAULT '{}'`);
  // Page speed: the page's raw HTML, gzipped, for the last few runs of each address (download only; the summary used to compare runs is in report.pageSource).
  await pool.query(`ALTER TABLE html_audits ADD COLUMN IF NOT EXISTS "pageSource" BYTEA`);
  // Page speed: the owner's paragraph of changes made to the site before this run ("Changes I made").
  await pool.query(`ALTER TABLE html_audits ADD COLUMN IF NOT EXISTS "changeNotes" TEXT NOT NULL DEFAULT ''`);

  // AI Visibility audits (docs/ai-visibility.md). The whole report lives in `report`;
  // score/summary are copied out so the saved-run list does not need to parse every row.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS ai_visibility_audits (
      id              SERIAL PRIMARY KEY,
      "userId"        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name            TEXT NOT NULL DEFAULT 'Untitled',
      url             TEXT NOT NULL,
      score           INTEGER NOT NULL DEFAULT 0,
      summary         TEXT NOT NULL DEFAULT '',
      report          JSONB NOT NULL DEFAULT '{}',
      "createdAt"     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      "updatedAt"     TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_ai_visibility_audits_user_updated
      ON ai_visibility_audits ("userId", "updatedAt" DESC)
  `);
  // Audits run in the background (2026-11-13): status is running/done/failed, progress is the
  // current step for the page to show, error is why a run failed. Existing rows are 'done'.
  await pool.query(`ALTER TABLE ai_visibility_audits ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'done'`);
  await pool.query(`ALTER TABLE ai_visibility_audits ADD COLUMN IF NOT EXISTS progress TEXT NOT NULL DEFAULT ''`);
  await pool.query(`ALTER TABLE ai_visibility_audits ADD COLUMN IF NOT EXISTS error TEXT NOT NULL DEFAULT ''`);
  // A run cannot survive a restart (it lives in the server process), so any still marked
  // running at boot was cut off.
  await pool.query(`
    UPDATE ai_visibility_audits
       SET status='failed', progress='', error='The server restarted while this audit was running. Run it again.'
     WHERE status='running'
  `);

  // Shares Compliance Advisory (docs/shares-compliance.md). One report per admin per run; source snapshots are
  // kept with it so a saved report can be read, exported and restored from the recycle bin without refetching.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS shares_compliance_reports (
      id              SERIAL PRIMARY KEY,
      "userId"        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      status          TEXT NOT NULL DEFAULT 'running',
      "trigger"       TEXT NOT NULL DEFAULT 'manual',
      "modelId"       TEXT NOT NULL DEFAULT '',
      summary         TEXT NOT NULL DEFAULT '',
      report          JSONB NOT NULL DEFAULT '{}',
      markdown        TEXT NOT NULL DEFAULT '',
      "contentHash"   TEXT NOT NULL DEFAULT '',
      error           TEXT NOT NULL DEFAULT '',
      "createdAt"     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      "updatedAt"     TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS shares_compliance_sources (
      id              SERIAL PRIMARY KEY,
      "reportId"      INTEGER NOT NULL REFERENCES shares_compliance_reports(id) ON DELETE CASCADE,
      "userId"        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      "sourceId"      TEXT NOT NULL,
      label           TEXT NOT NULL DEFAULT '',
      url             TEXT NOT NULL DEFAULT '',
      "finalUrl"      TEXT NOT NULL DEFAULT '',
      status          TEXT NOT NULL DEFAULT 'unavailable',
      reason          TEXT NOT NULL DEFAULT '',
      hash            TEXT NOT NULL DEFAULT '',
      title           TEXT NOT NULL DEFAULT '',
      excerpt         TEXT NOT NULL DEFAULT '',
      "fetchedAt"     TIMESTAMPTZ,
      "createdAt"     TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_shares_compliance_reports_user_created
      ON shares_compliance_reports ("userId", "createdAt" DESC)
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_shares_compliance_sources_report
      ON shares_compliance_sources ("reportId", id)
  `);

  // Finance Compliance Advisory (docs/finance-compliance.md). Separate history from Shares: same fixed ATO
  // watch list and safe fetch, but its own report rows, snapshots, usage feature and spend cap.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS finance_compliance_reports (
      id              SERIAL PRIMARY KEY,
      "userId"        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      status          TEXT NOT NULL DEFAULT 'running',
      "trigger"       TEXT NOT NULL DEFAULT 'manual',
      "modelId"       TEXT NOT NULL DEFAULT '',
      summary         TEXT NOT NULL DEFAULT '',
      report          JSONB NOT NULL DEFAULT '{}',
      markdown        TEXT NOT NULL DEFAULT '',
      "contentHash"   TEXT NOT NULL DEFAULT '',
      error           TEXT NOT NULL DEFAULT '',
      "createdAt"     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      "updatedAt"     TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS finance_compliance_sources (
      id              SERIAL PRIMARY KEY,
      "reportId"      INTEGER NOT NULL REFERENCES finance_compliance_reports(id) ON DELETE CASCADE,
      "userId"        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      "sourceId"      TEXT NOT NULL,
      label           TEXT NOT NULL DEFAULT '',
      url             TEXT NOT NULL DEFAULT '',
      "finalUrl"      TEXT NOT NULL DEFAULT '',
      status          TEXT NOT NULL DEFAULT 'unavailable',
      reason          TEXT NOT NULL DEFAULT '',
      hash            TEXT NOT NULL DEFAULT '',
      title           TEXT NOT NULL DEFAULT '',
      excerpt         TEXT NOT NULL DEFAULT '',
      "fetchedAt"     TIMESTAMPTZ,
      "createdAt"     TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_finance_compliance_reports_user_created
      ON finance_compliance_reports ("userId", "createdAt" DESC)
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_finance_compliance_sources_report
      ON finance_compliance_sources ("reportId", id)
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS gsc_tokens (
      id             SERIAL PRIMARY KEY,
      "userId"       INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
      "accessToken"  TEXT NOT NULL,
      "refreshToken" TEXT,
      "tokenType"    TEXT DEFAULT 'Bearer',
      "expiryDate"   BIGINT,
      scope          TEXT,
      email          TEXT,
      "createdAt"    TIMESTAMPTZ DEFAULT NOW(),
      "updatedAt"    TIMESTAMPTZ DEFAULT NOW()
    )
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS gsc_snapshots (
      id          SERIAL PRIMARY KEY,
      "userId"    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      "siteUrl"   TEXT NOT NULL,
      report      JSONB NOT NULL DEFAULT '{}',
      "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_gsc_snapshots_user_created
      ON gsc_snapshots ("userId", "createdAt" DESC)
  `);

  // ── Finance: quotes + N-T tax code ───────────────────────────────────────
  await pool.query(`ALTER TABLE fin_invoices ADD COLUMN IF NOT EXISTS "docType" TEXT NOT NULL DEFAULT 'invoice'`);
  await pool.query(`ALTER TABLE fin_invoice_items ADD COLUMN IF NOT EXISTS "gstCode" TEXT NOT NULL DEFAULT 'GST'`);
  // Back-fill: items where gst=0 but amount>0 were intentionally non-taxable
  await pool.query(`UPDATE fin_invoice_items SET "gstCode"='NT' WHERE "gstCode"='GST' AND gst=0 AND amount>0`);
  // Extend status constraint to cover quote lifecycle values
  await pool.query(`ALTER TABLE fin_invoices DROP CONSTRAINT IF EXISTS fin_invoices_status_check`);
  await pool.query(`ALTER TABLE fin_invoices ADD CONSTRAINT fin_invoices_status_check CHECK(status IN ('draft','sent','paid','void','accepted','declined'))`);

  // ── Finance: Super Payable + Superannuation Expense accounts ─────────────
  // Ensure these accounts exist for all users who already have a chart of accounts
  await pool.query(`
    INSERT INTO fin_accounts ("userId", code, name, type, "isSystem")
    SELECT DISTINCT "userId", '2300', 'Super Payable', 'liability', true
    FROM fin_accounts
    ON CONFLICT ("userId", code) DO NOTHING
  `);
  await pool.query(`
    INSERT INTO fin_accounts ("userId", code, name, type, "isSystem")
    SELECT DISTINCT "userId", '6100', 'Superannuation Expense', 'expense', true
    FROM fin_accounts
    ON CONFLICT ("userId", code) DO NOTHING
  `);

  // ── Finance: data integrity migrations ───────────────────────────────────

  // 1. Remove orphan journal entries whose source row no longer exists.
  //    These were left behind by delete routes that didn't clean up journals.
  await pool.query(`
    DELETE FROM fin_journal_entries
    WHERE type = 'invoice'
      AND "sourceId" NOT IN (SELECT id FROM fin_invoices)
  `);
  await pool.query(`
    DELETE FROM fin_journal_entries
    WHERE type = 'payment'
      AND "sourceId" NOT IN (SELECT id FROM fin_invoices)
  `);
  await pool.query(`
    DELETE FROM fin_journal_entries
    WHERE type = 'expense'
      AND "sourceId" NOT IN (SELECT id FROM fin_expenses)
  `);
  await pool.query(`
    DELETE FROM fin_journal_entries
    WHERE type = 'wage'
      AND "sourceId" NOT IN (SELECT id FROM fin_wages)
  `);

  // 2. Remove invoice journals for invoices still in draft status.
  //    Journals now only post when an invoice is sent. Void invoices are not transactions either.
  await pool.query(`
    DELETE FROM fin_journal_entries
    WHERE type = 'invoice'
      AND "sourceId" IN (
        SELECT id FROM fin_invoices WHERE status IN ('draft','void')
      )
  `);

  // 3. Back-fill missing super journal lines for existing wage entries.
  //    For each wage with superannuation > 0 that has a journal entry but
  //    no Super Expense line, add the missing DR Super Expense / CR Super Payable lines.
  await pool.query(`
    DO $$
    DECLARE
      w   RECORD;
      e   RECORD;
      exp_id INTEGER;
      liab_id INTEGER;
    BEGIN
      FOR w IN
        SELECT fw.id, fw."userId", fw.superannuation, fw.date
        FROM fin_wages fw
        WHERE fw.superannuation > 0
      LOOP
        -- Find the journal entry for this wage
        SELECT je.id INTO e
        FROM fin_journal_entries je
        WHERE je."userId" = w."userId"
          AND je."sourceId" = w.id
          AND je.type = 'wage'
        LIMIT 1;

        IF e.id IS NULL THEN CONTINUE; END IF;

        -- Only add lines if Super Expense line is missing
        IF EXISTS (
          SELECT 1 FROM fin_journal_lines jl
          JOIN fin_accounts fa ON fa.id = jl."accountId"
          WHERE jl."entryId" = e.id AND fa.code = '6100'
        ) THEN CONTINUE; END IF;

        -- Get the Super Expense and Super Payable account IDs for this user
        SELECT id INTO exp_id  FROM fin_accounts WHERE "userId" = w."userId" AND code = '6100' LIMIT 1;
        SELECT id INTO liab_id FROM fin_accounts WHERE "userId" = w."userId" AND code = '2300' LIMIT 1;

        IF exp_id IS NULL OR liab_id IS NULL THEN CONTINUE; END IF;

        INSERT INTO fin_journal_lines ("entryId", "accountId", debit, credit)
        VALUES (e.id, exp_id,  w.superannuation, 0),
               (e.id, liab_id, 0, w.superannuation);
      END LOOP;
    END $$
  `);
  // ── Finance: recurring invoices & expenses ───────────────────────────────
  await pool.query(`
    CREATE TABLE IF NOT EXISTS fin_recurring (
      id           SERIAL PRIMARY KEY,
      "userId"     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      type         TEXT NOT NULL CHECK(type IN ('invoice','expense')),
      label        TEXT NOT NULL DEFAULT '',
      frequency    TEXT NOT NULL CHECK(frequency IN ('weekly','fortnightly','monthly','quarterly','annually')),
      "nextDate"   DATE NOT NULL,
      active       BOOLEAN NOT NULL DEFAULT TRUE,
      template     JSONB NOT NULL DEFAULT '{}',
      "createdAt"  TIMESTAMPTZ DEFAULT NOW(),
      "updatedAt"  TIMESTAMPTZ DEFAULT NOW()
    )
  `);

  // ── Finance: journal balance guarantee — allow 'drawing' type ────────────
  await pool.query(`
    DO $$
    BEGIN
      ALTER TABLE fin_journal_entries DROP CONSTRAINT IF EXISTS fin_journal_entries_type_check;
      ALTER TABLE fin_journal_entries
        ADD CONSTRAINT fin_journal_entries_type_check
        CHECK(type IN ('manual','invoice','payment','expense','wage','bas','interest','drawing'));
    EXCEPTION WHEN OTHERS THEN NULL;
    END $$
  `);

  // Assets register added three new journal types (asset_purchase at cost, depreciation for the
  // annual decline, asset_disposal for the balancing derecognition entry) — extend the allowed
  // list rather than reusing 'expense'/'manual', so these stay distinguishable in the journal.
  await pool.query(`
    DO $$
    BEGIN
      ALTER TABLE fin_journal_entries DROP CONSTRAINT IF EXISTS fin_journal_entries_type_check;
      ALTER TABLE fin_journal_entries
        ADD CONSTRAINT fin_journal_entries_type_check
        CHECK(type IN ('manual','invoice','payment','expense','wage','bas','interest','drawing','asset_purchase','depreciation','asset_disposal'));
    EXCEPTION WHEN OTHERS THEN NULL;
    END $$
  `);

  // ── Finance: Owner's Drawings (sole-trader equity withdrawals) ───────────
  await pool.query(`
    INSERT INTO fin_accounts ("userId", code, name, type, "isSystem")
    SELECT DISTINCT "userId", '3100', E'Owner\\'s Drawings', 'equity', true
    FROM fin_accounts
    ON CONFLICT ("userId", code) DO NOTHING
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS fin_drawings (
      id           SERIAL PRIMARY KEY,
      "userId"     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      date         DATE NOT NULL DEFAULT CURRENT_DATE,
      description  TEXT,
      amount       NUMERIC(10,2) NOT NULL,
      "paidViaId"  INTEGER REFERENCES fin_accounts(id) ON DELETE SET NULL,
      "createdAt"  TIMESTAMPTZ DEFAULT NOW(),
      "updatedAt"  TIMESTAMPTZ DEFAULT NOW()
    )
  `);

  // ── Finance: annual budgets (Budget vs Actual report) ────────────────────
  // One row per FY ("2025-26") per kind per transaction code; a missing row means "no budget".
  await pool.query(`
    CREATE TABLE IF NOT EXISTS fin_budgets (
      id          SERIAL PRIMARY KEY,
      "userId"    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      fy          TEXT NOT NULL,
      kind        TEXT NOT NULL CHECK(kind IN ('income','expense')),
      code        TEXT NOT NULL,
      amount      NUMERIC(12,2) NOT NULL DEFAULT 0,
      "updatedAt" TIMESTAMPTZ DEFAULT NOW(),
      UNIQUE("userId", fy, kind, code)
    )
  `);

  // ── Finance: capital asset flag on expenses ──────────────────────────────
  await pool.query(`ALTER TABLE fin_expenses ADD COLUMN IF NOT EXISTS "isCapitalAsset" BOOLEAN NOT NULL DEFAULT FALSE`);

  // ── Finance: vehicle & home-office method-tracked expenses ───────────────
  // Small side tables linked 1:1 to the fin_expenses row that posted the journal,
  // so the deductible amount still flows through the normal expense journal/P&L/BAS.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS fin_vehicle_expenses (
      id                    SERIAL PRIMARY KEY,
      "userId"              INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      "expenseId"           INTEGER NOT NULL REFERENCES fin_expenses(id) ON DELETE CASCADE,
      method                TEXT NOT NULL CHECK(method IN ('cents_per_km','logbook')),
      km                    NUMERIC(10,2),
      "ratePerKm"           NUMERIC(6,4),
      "businessUsePercent"  NUMERIC(5,2),
      "actualCost"          NUMERIC(10,2),
      "createdAt"           TIMESTAMPTZ DEFAULT NOW(),
      UNIQUE("expenseId")
    )
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS fin_home_office_expenses (
      id                    SERIAL PRIMARY KEY,
      "userId"              INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      "expenseId"           INTEGER NOT NULL REFERENCES fin_expenses(id) ON DELETE CASCADE,
      method                TEXT NOT NULL CHECK(method IN ('fixed_rate','actual_cost')),
      hours                 NUMERIC(10,2),
      "ratePerHour"         NUMERIC(6,4),
      "businessUsePercent"  NUMERIC(5,2),
      "actualCost"          NUMERIC(10,2),
      "createdAt"           TIMESTAMPTZ DEFAULT NOW(),
      UNIQUE("expenseId")
    )
  `);

  // One-off expense-type evidence per home-office running-cost category (electricity/internet/
  // phone/stationery) — the ATO fixed-rate method needs one bill per category to show the cost
  // genuinely exists, not one per claim. UNIQUE(userId, category) so a new upload replaces the
  // prior one rather than accumulating — only the latest is needed as evidence.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS fin_home_office_evidence (
      id           SERIAL PRIMARY KEY,
      "userId"     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      category     TEXT NOT NULL CHECK(category IN ('electricity','internet','phone','stationery')),
      "fileName"   TEXT NOT NULL,
      "uploadedAt" TIMESTAMPTZ DEFAULT NOW(),
      UNIQUE("userId", category)
    )
  `);

  // Trip-purpose dropdown on vehicle entries (description/organization aid only — the ATO
  // logbook/diary substantiation record is still the user's own, this doesn't replace it).
  await pool.query(`ALTER TABLE fin_vehicle_expenses ADD COLUMN IF NOT EXISTS purpose TEXT`);

  // Daily WFH hours diary — a SEPARATE, purely-substantiation record from fin_home_office_expenses
  // above. This table has zero journal/accounting impact; it exists only so the global daily popup
  // (and the Home Office card's "unfilled days" list) can track a genuine contemporaneous
  // hours-worked-from-home diary, as distinct from the periodic dollar-deduction entries the user
  // still enters manually via the existing "Save Hours" flow. UNIQUE(userId, date) so re-answering
  // the same date updates rather than duplicates. `hours` allows 0 ("didn't work from home that
  // day" is a valid, explicitly saveable answer, distinct from "not yet answered" i.e. no row).
  await pool.query(`
    CREATE TABLE IF NOT EXISTS fin_home_office_daily_log (
      id           SERIAL PRIMARY KEY,
      "userId"     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      date         DATE NOT NULL,
      hours        NUMERIC(5,2) NOT NULL CHECK(hours >= 0),
      source       TEXT NOT NULL DEFAULT 'manual',
      "createdAt"  TIMESTAMPTZ DEFAULT NOW(),
      "updatedAt"  TIMESTAMPTZ DEFAULT NOW(),
      UNIQUE("userId", date)
    )
  `);

  // Trace which diary rows a periodic bulk-posted deduction actually rolled up, so an audit
  // question ("show me how you got to $X") can be answered by pointing at specific diary rows,
  // not just a lump total. NULL = not yet posted (still "pending"); set once, on posting, and
  // never changed again — a diary row belongs to at most one posted expense for its lifetime.
  await pool.query(`ALTER TABLE fin_home_office_daily_log ADD COLUMN IF NOT EXISTS "postedExpenseId" INTEGER REFERENCES fin_expenses(id) ON DELETE SET NULL`);

  // Per-trip vehicle diary — mirrors fin_home_office_daily_log's role for cents-per-km: a
  // contemporaneous substantiation record, separate from the ledger. Multiple trips per day are
  // normal (no UNIQUE constraint, unlike the home-office diary which is one row per day). Only
  // used by the cents_per_km method — logbook substantiation is odometer readings + logbook
  // sample, already handled elsewhere, not per-trip logging. "postedExpenseId" NULL = pending
  // (not yet rolled into a bulk Vehicle Expense posting); set once when posted, never re-posted.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS fin_vehicle_trip_log (
      id                 SERIAL PRIMARY KEY,
      "userId"           INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      "tripDate"         DATE NOT NULL,
      km                 NUMERIC(10,2) NOT NULL CHECK(km >= 0),
      purpose            TEXT,
      description        TEXT,
      "postedExpenseId"  INTEGER REFERENCES fin_expenses(id) ON DELETE SET NULL,
      "createdAt"        TIMESTAMPTZ DEFAULT NOW()
    )
  `);

  // Assets register — one table regardless of asset count, per the design principle that a
  // register handling 1 asset and one handling 50 should be structurally identical; only the
  // row count differs. Covers both branches: amount <= $300 auto-routes to an immediate
  // deduction (no method/effectiveLife needed), amount > $300 needs a depreciation method and,
  // for prime_cost/diminishing_value (not low_value_pool), an effective life. Depreciation is
  // computed generically by looping over active (non-fully-depreciated, non-disposed) assets
  // each FY — see computeAssetYearDepreciation() in finance.js — not as a one-off per-item calc.
  // "accumulatedDepreciation" + "lastDepreciatedFy" track state so a FY is never double-posted
  // and diminishing-value's opening base (cost - accumulated) is always derivable. Disposal
  // fields exist from day one (even with zero disposals yet) so a later profit/loss-on-disposal
  // balancing adjustment doesn't need a retrofit migration.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS fin_assets (
      id                        SERIAL PRIMARY KEY,
      "userId"                  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      "datePurchased"           DATE NOT NULL,
      "dateFirstUsed"           DATE NOT NULL,
      description               TEXT NOT NULL,
      amount                    NUMERIC(12,2) NOT NULL CHECK(amount > 0),
      "businessUsePercent"      NUMERIC(5,2) NOT NULL DEFAULT 100 CHECK("businessUsePercent" > 0 AND "businessUsePercent" <= 100),
      method                    TEXT CHECK(method IN ('immediate','low_value_pool','prime_cost','diminishing_value')),
      "effectiveLifeYears"      NUMERIC(5,2),
      "accumulatedDepreciation" NUMERIC(12,2) NOT NULL DEFAULT 0,
      "lastDepreciatedFy"       TEXT,
      "immediateExpenseId"      INTEGER REFERENCES fin_expenses(id) ON DELETE SET NULL,
      "disposedDate"            DATE,
      "disposalAmount"          NUMERIC(12,2),
      "createdAt"               TIMESTAMPTZ DEFAULT NOW(),
      "updatedAt"               TIMESTAMPTZ DEFAULT NOW()
    )
  `);

  // How the asset purchase itself was paid for — separate from the depreciation schedule.
  // A capital asset's full cost hits the balance sheet (Fixed Assets) immediately regardless of
  // method, the same as any other purchase; depreciation only ever affects book value later.
  // Missing this was a real gap: a >$300 asset previously posted no purchase journal entry at
  // all, so a credit-card purchase had no way to be settled like a normal CC expense.
  await pool.query(`ALTER TABLE fin_assets ADD COLUMN IF NOT EXISTS "paidViaId" INTEGER REFERENCES fin_accounts(id) ON DELETE SET NULL`);
  await pool.query(`ALTER TABLE fin_assets ADD COLUMN IF NOT EXISTS "ccSettled" BOOLEAN NOT NULL DEFAULT FALSE`);
  // GST paid at purchase — separate from "amount" (the ex-GST cost basis used for thresholds and
  // depreciation). Real bug this fixes: a GST-inclusive purchase previously had its GST silently
  // dropped from the purchase journal entirely, so a CC-paid asset's settlement amount never
  // matched the actual card charge.
  await pool.query(`ALTER TABLE fin_assets ADD COLUMN IF NOT EXISTS gst NUMERIC(12,2) NOT NULL DEFAULT 0`);

  // ── Finance: field-level audit log ────────────────────────────────────────
  // Captured by database triggers, not route code, so no code path (present or future) can change a
  // financial record without leaving a row here. UPDATE rows carry only the fields that changed
  // ({field: {from, to}}); INSERT/DELETE rows carry the whole row. Invoice line items are not logged
  // individually (an edit rebuilds them) -- the invoice's subtotal/gst/total changes are. No FK on
  // "userId" on purpose: the trail must survive (and never block) a user's deletion. Updates to the
  // log itself are rejected; there is no route that deletes from it.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS fin_audit_log (
      id              BIGSERIAL PRIMARY KEY,
      "userId"        INTEGER NOT NULL,
      "tableName"     TEXT NOT NULL,
      "rowId"         INTEGER,
      label           TEXT,
      action          TEXT NOT NULL CHECK (action IN ('INSERT','UPDATE','DELETE')),
      "changedFields" JSONB,
      "rowData"       JSONB,
      "createdAt"     TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_fin_audit_user_created ON fin_audit_log ("userId", "createdAt" DESC)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_fin_audit_row ON fin_audit_log ("tableName", "rowId")`);
  await pool.query(`
    CREATE OR REPLACE FUNCTION fin_audit_trigger() RETURNS trigger AS $$
    DECLARE
      o JSONB; n JSONB; k TEXT; diff JSONB := '{}'::jsonb; src JSONB;
    BEGIN
      IF TG_OP = 'DELETE' THEN
        src := to_jsonb(OLD);
        INSERT INTO fin_audit_log ("userId","tableName","rowId",label,action,"rowData")
        VALUES ((src->>'userId')::int, TG_TABLE_NAME, NULLIF(src->>'id','')::int,
                COALESCE(src->>'number', src->>'description', src->>'title', src->>'name', src->>'employee', src->>'key', src->>'code'),
                'DELETE', src);
      ELSIF TG_OP = 'INSERT' THEN
        src := to_jsonb(NEW);
        INSERT INTO fin_audit_log ("userId","tableName","rowId",label,action,"rowData")
        VALUES ((src->>'userId')::int, TG_TABLE_NAME, NULLIF(src->>'id','')::int,
                COALESCE(src->>'number', src->>'description', src->>'title', src->>'name', src->>'employee', src->>'key', src->>'code'),
                'INSERT', src);
      ELSE
        o := to_jsonb(OLD); n := to_jsonb(NEW);
        FOR k IN SELECT jsonb_object_keys(n) LOOP
          IF k NOT IN ('updatedAt') AND (o->k) IS DISTINCT FROM (n->k) THEN
            diff := diff || jsonb_build_object(k, jsonb_build_object('from', o->k, 'to', n->k));
          END IF;
        END LOOP;
        IF diff <> '{}'::jsonb THEN
          INSERT INTO fin_audit_log ("userId","tableName","rowId",label,action,"changedFields")
          VALUES ((n->>'userId')::int, TG_TABLE_NAME, NULLIF(n->>'id','')::int,
                  COALESCE(n->>'number', n->>'description', n->>'title', n->>'name', n->>'employee', n->>'key', n->>'code'),
                  'UPDATE', diff);
        END IF;
      END IF;
      RETURN NULL;
    END;
    $$ LANGUAGE plpgsql
  `);
  await pool.query(`
    CREATE OR REPLACE FUNCTION fin_audit_log_immutable() RETURNS trigger AS $$
    BEGIN
      RAISE EXCEPTION 'fin_audit_log is append-only';
    END;
    $$ LANGUAGE plpgsql
  `);
  await pool.query(`DROP TRIGGER IF EXISTS trg_fin_audit_log_immutable ON fin_audit_log`);
  await pool.query(`CREATE TRIGGER trg_fin_audit_log_immutable BEFORE UPDATE ON fin_audit_log FOR EACH ROW EXECUTE FUNCTION fin_audit_log_immutable()`);
  for (const t of ['fin_invoices','fin_expenses','fin_wages','fin_drawings','fin_assets','fin_accounts','fin_suppliers',
                   'fin_tx_codes','fin_recurring','fin_budgets','fin_bas_quarters']) {
    await pool.query(`DROP TRIGGER IF EXISTS trg_fin_audit ON ${t}`);
    await pool.query(`CREATE TRIGGER trg_fin_audit AFTER INSERT OR UPDATE OR DELETE ON ${t} FOR EACH ROW EXECUTE FUNCTION fin_audit_trigger()`);
  }
  // Manual journal entries are user input (everything else in the journal is derived from the
  // records above); settings rows are logged for Finance keys only (rates, method locks, bank details).
  await pool.query(`DROP TRIGGER IF EXISTS trg_fin_audit_ins ON fin_journal_entries`);
  await pool.query(`DROP TRIGGER IF EXISTS trg_fin_audit_del ON fin_journal_entries`);
  await pool.query(`CREATE TRIGGER trg_fin_audit_ins AFTER INSERT ON fin_journal_entries FOR EACH ROW WHEN (NEW.type = 'manual') EXECUTE FUNCTION fin_audit_trigger()`);
  await pool.query(`CREATE TRIGGER trg_fin_audit_del AFTER DELETE ON fin_journal_entries FOR EACH ROW WHEN (OLD.type = 'manual') EXECUTE FUNCTION fin_audit_trigger()`);
  await pool.query(`DROP TRIGGER IF EXISTS trg_fin_audit_ins ON settings`);
  await pool.query(`DROP TRIGGER IF EXISTS trg_fin_audit_upd ON settings`);
  await pool.query(`DROP TRIGGER IF EXISTS trg_fin_audit_del ON settings`);
  await pool.query(`CREATE TRIGGER trg_fin_audit_ins AFTER INSERT ON settings FOR EACH ROW WHEN (NEW.key LIKE 'fin\\_%') EXECUTE FUNCTION fin_audit_trigger()`);
  await pool.query(`CREATE TRIGGER trg_fin_audit_upd AFTER UPDATE ON settings FOR EACH ROW WHEN (NEW.key LIKE 'fin\\_%') EXECUTE FUNCTION fin_audit_trigger()`);
  await pool.query(`CREATE TRIGGER trg_fin_audit_del AFTER DELETE ON settings FOR EACH ROW WHEN (OLD.key LIKE 'fin\\_%') EXECUTE FUNCTION fin_audit_trigger()`);

  // ── Finance: supplier bills (Accounts Payable) ───────────────────────────
  // A bill is an expense paid via a liability account (Accounts Payable, or a card). dueDate is when
  // the supplier wants paying; settledDate is when it was actually paid, so Aged Payables can be
  // date-accurate. Rows settled before these columns existed have a NULL settledDate (treated as
  // paid before any as-of date).
  await pool.query(`ALTER TABLE fin_expenses ADD COLUMN IF NOT EXISTS "dueDate" DATE`);
  await pool.query(`ALTER TABLE fin_expenses ADD COLUMN IF NOT EXISTS "settledDate" DATE`);
  await pool.query(`ALTER TABLE fin_assets ADD COLUMN IF NOT EXISTS "settledDate" DATE`);

  // ── Finance: BAS completeness ────────────────────────────────────────────
  // "paygInstalment" is label T7 (an income-tax prepayment, entered per quarter); "inputTaxed" marks
  // a purchase made to produce input-taxed sales (label G13 -- carries no GST credit).
  await pool.query(`ALTER TABLE fin_bas_quarters ADD COLUMN IF NOT EXISTS "paygInstalment" NUMERIC(12,2) NOT NULL DEFAULT 0`);
  await pool.query(`ALTER TABLE fin_expenses ADD COLUMN IF NOT EXISTS "inputTaxed" BOOLEAN NOT NULL DEFAULT FALSE`);

  // GST collected on the sale of an asset (1/11 of proceeds when the price includes GST). It is reported
  // in the BAS on the disposal date (G1 / 1A) alongside invoiced sales.
  await pool.query(`ALTER TABLE fin_assets ADD COLUMN IF NOT EXISTS "disposalGst" NUMERIC(12,2) NOT NULL DEFAULT 0`);

  // ── Finance: document library (evidence for the books) ───────────────────
  // One uploaded file (e.g. a monthly provider statement) can be linked to many expenses/assets; an
  // expense can have many documents. Files live under UPLOAD_DIR/finance-docs/<userId>/.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS fin_documents (
      id             SERIAL PRIMARY KEY,
      "userId"       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      kind           TEXT NOT NULL DEFAULT 'other' CHECK (kind IN ('invoice','receipt','statement','bank_statement','ato_notice','other')),
      title          TEXT NOT NULL,
      supplier       TEXT,
      fy             TEXT NOT NULL,
      "docDate"      DATE,
      notes          TEXT,
      "originalName" TEXT NOT NULL,
      "storedName"   TEXT NOT NULL,
      "mimeType"     TEXT,
      "sizeBytes"    BIGINT NOT NULL DEFAULT 0,
      "createdAt"    TIMESTAMPTZ DEFAULT NOW()
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_fin_documents_user_fy ON fin_documents ("userId", fy)`);

  // Shares source documents (broker EOFY statements etc.) for the accountant pack. Kept apart from
  // fin_documents on purpose: the private trading account is not part of the business books.
  // Files live under UPLOAD_DIR/shares-docs/<userId>/.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS share_documents (
      id             SERIAL PRIMARY KEY,
      "userId"       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title          TEXT NOT NULL,
      fy             TEXT NOT NULL,
      "docDate"      DATE,
      notes          TEXT,
      "originalName" TEXT NOT NULL,
      "storedName"   TEXT NOT NULL,
      "mimeType"     TEXT,
      "sizeBytes"    BIGINT NOT NULL DEFAULT 0,
      "createdAt"    TIMESTAMPTZ DEFAULT NOW()
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_share_documents_user_fy ON share_documents ("userId", fy)`);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS fin_document_links (
      id           SERIAL PRIMARY KEY,
      "documentId" INTEGER NOT NULL REFERENCES fin_documents(id) ON DELETE CASCADE,
      "expenseId"  INTEGER REFERENCES fin_expenses(id) ON DELETE CASCADE,
      "assetId"    INTEGER REFERENCES fin_assets(id) ON DELETE CASCADE,
      CHECK ((("expenseId" IS NOT NULL)::int + ("assetId" IS NOT NULL)::int) = 1)
    )
  `);
  await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS uq_fin_doc_link_expense ON fin_document_links ("documentId","expenseId") WHERE "expenseId" IS NOT NULL`);
  await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS uq_fin_doc_link_asset ON fin_document_links ("documentId","assetId") WHERE "assetId" IS NOT NULL`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_fin_doc_link_expense ON fin_document_links ("expenseId")`);
  await pool.query(`DROP TRIGGER IF EXISTS trg_fin_audit ON fin_documents`);
  await pool.query(`CREATE TRIGGER trg_fin_audit AFTER INSERT OR UPDATE OR DELETE ON fin_documents FOR EACH ROW EXECUTE FUNCTION fin_audit_trigger()`);

  // A redacted copy of a statement points back at the original it was made from (the original is kept).
  await pool.query(`ALTER TABLE fin_documents ADD COLUMN IF NOT EXISTS "redactedFromId" INTEGER REFERENCES fin_documents(id) ON DELETE SET NULL`);

  // ── Finance: statement review (bank / card statement lines read from an uploaded document) ──
  // One row per statement document, one row per transaction. Each line is approved as business or
  // personal; a business line can carry a suggested/confirmed match to an invoice or expense. Nothing
  // here posts to the journal — it is a review layer over fin_documents.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS fin_statements (
      id               SERIAL PRIMARY KEY,
      "userId"         INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      "documentId"     INTEGER NOT NULL UNIQUE REFERENCES fin_documents(id) ON DELETE CASCADE,
      kind             TEXT NOT NULL DEFAULT 'bank' CHECK (kind IN ('bank','card')),
      bank             TEXT,
      product          TEXT,
      bsb              TEXT,
      "accountNumber"  TEXT,
      "periodStart"    DATE,
      "periodEnd"      DATE,
      "openingBalance" NUMERIC(14,2),
      "closingBalance" NUMERIC(14,2),
      "createdAt"      TIMESTAMPTZ DEFAULT NOW()
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_fin_statements_user ON fin_statements ("userId", "periodStart")`);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS fin_statement_lines (
      id               SERIAL PRIMARY KEY,
      "statementId"    INTEGER NOT NULL REFERENCES fin_statements(id) ON DELETE CASCADE,
      "userId"         INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      "lineNo"         INTEGER NOT NULL,
      date             DATE NOT NULL,
      description      TEXT NOT NULL,
      amount           NUMERIC(14,2) NOT NULL,
      balance          NUMERIC(14,2),
      decision         TEXT NOT NULL DEFAULT 'pending' CHECK (decision IN ('pending','business','personal')),
      "matchInvoiceId" INTEGER REFERENCES fin_invoices(id) ON DELETE SET NULL,
      "matchExpenseId" INTEGER REFERENCES fin_expenses(id) ON DELETE SET NULL,
      "matchStrength"  TEXT CHECK ("matchStrength" IN ('exact','possible')),
      "matchNote"      TEXT,
      "decidedAt"      TIMESTAMPTZ
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_fin_statement_lines_stmt ON fin_statement_lines ("statementId", "lineNo")`);

  // ── Finance: what the receipt reader found on a document (server/services/vendorDocument/) ──
  // Stored on the document itself so nothing else is needed: supplier/docDate/kind/fy/title are filled in
  // from the document, and these hold the figures the match to an expense uses. readCurrency NULL = the
  // document only showed "$". readCheck is set when the figures did not add up (shown to the person).
  await pool.query(`ALTER TABLE fin_documents ADD COLUMN IF NOT EXISTS "readAt" TIMESTAMPTZ`);
  await pool.query(`ALTER TABLE fin_documents ADD COLUMN IF NOT EXISTS "readTotal" NUMERIC(14,2)`);
  await pool.query(`ALTER TABLE fin_documents ADD COLUMN IF NOT EXISTS "readCurrency" TEXT`);
  await pool.query(`ALTER TABLE fin_documents ADD COLUMN IF NOT EXISTS "readCheck" TEXT`);
  // an earlier version of the reader kept its results in a separate table; it only held derived data
  await pool.query(`DROP TABLE IF EXISTS fin_document_reads`);

  // Editable ATO rate settings — never hardcoded in calculation code. Seed a sensible
  // current-year default once per user's first ensureAccounts() pass (see finance.js).

  // Per-financial-year method locks (vehicle: cents_per_km/logbook; home office: fixed_rate/
  // actual_cost) are stored as JSON-stringified maps in the existing `settings` table under
  // keys `fin_vehicle_method_by_year` / `fin_home_office_method_by_year`, e.g.
  // '{"2025-26":"cents_per_km"}' — same row/table convention as fin_vehicle_rate_per_km etc.,
  // no new table needed. ATO rule: one method per claim type per financial year, no mixing.

  // ── Translate agent ───────────────────────────────────────────────────────
  await pool.query(`
    CREATE TABLE IF NOT EXISTS translate_glossaries (
      id               SERIAL PRIMARY KEY,
      "userId"         INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name             TEXT NOT NULL,
      terms            JSONB NOT NULL DEFAULT '[]',
      "targetLanguage" TEXT,
      "isGlobal"       BOOLEAN NOT NULL DEFAULT FALSE,
      "createdAt"      TIMESTAMPTZ DEFAULT NOW(),
      "updatedAt"      TIMESTAMPTZ DEFAULT NOW()
    )
  `);
  await pool.query(`ALTER TABLE translate_glossaries ADD COLUMN IF NOT EXISTS "targetLanguage" TEXT`);
  await pool.query(`ALTER TABLE translate_glossaries ADD COLUMN IF NOT EXISTS "isGlobal" BOOLEAN NOT NULL DEFAULT FALSE`);
  // One global (auto-learned) glossary per user per target language.
  await pool.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_translate_glossaries_global_lang
    ON translate_glossaries ("userId", "targetLanguage")
    WHERE "isGlobal" = TRUE
  `);

  // Cross-job drift tracking: a term drifting once in one job is noise; the same term drifting
  // across several jobs is a real pattern worth a glossary/prompt fix. Incremented once per job
  // for every uncertainTerms entry that ISN'T a confirmed lock (no proposedTarget) — Enforcement
  // gap and Needs linguistic decision items on the Lessons learnt report. Read-only signal (a job
  // count), never written to directly by the client.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS translate_term_drift (
      id               SERIAL PRIMARY KEY,
      "userId"         INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      "targetLanguage" TEXT NOT NULL,
      "termKey"        TEXT NOT NULL,
      term             TEXT NOT NULL,
      "jobCount"       INTEGER NOT NULL DEFAULT 1,
      "lastJobId"       INTEGER,
      "firstSeenAt"    TIMESTAMPTZ DEFAULT NOW(),
      "lastSeenAt"     TIMESTAMPTZ DEFAULT NOW()
    )
  `);
  await pool.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_translate_term_drift_key
    ON translate_term_drift ("userId", "targetLanguage", "termKey")
  `);

  // Audit trail for "Lessons learnt" apply actions — the panel's own selections write global
  // instructions to a Settings text blob and glossary terms to a per-language learned glossary,
  // neither of which carries any history of what was applied, when, or from which job. One row
  // per applied item (a global instruction line, or a locked/do-not-translate/regional-form
  // term), so both "Global rules applied" and "Terms locked for <language>" can be listed with a
  // date and source job, instead of reconstructing it from a growing text blob and term `note`
  // fields. Read-only display data — never consulted by the translate pipeline itself.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS translate_lessons_log (
      id               SERIAL PRIMARY KEY,
      "userId"         INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      scope            TEXT NOT NULL CHECK (scope IN ('global', 'language')),
      "targetLanguage" TEXT,
      disposition      TEXT NOT NULL,
      "sourceTerm"     TEXT,
      "targetTerm"     TEXT,
      detail           TEXT NOT NULL,
      "jobId"          INTEGER,
      "jobFilename"    TEXT,
      "createdAt"      TIMESTAMPTZ DEFAULT NOW()
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_translate_lessons_log_user ON translate_lessons_log ("userId", "createdAt" DESC)`);

  // PDF Tools → PDF → HTML runs as a background job (services/pdfToHtmlJobs.js): the page can be left while the AI writes, and the result,
  // its pictures and its undo list are here when the person comes back. One row per web page; change requests update the same row.
  // Kept 7 days (temporary working copies, like Graphics' job results; the person downloads the zip). See docs/pdf-agent.md.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS pdf_html_jobs (
      id                SERIAL PRIMARY KEY,
      "userId"          INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      filename          TEXT NOT NULL DEFAULT '',
      kind              TEXT NOT NULL DEFAULT 'create',
      status            TEXT NOT NULL DEFAULT 'running',
      stage             TEXT,
      progress          INTEGER NOT NULL DEFAULT 0,
      "charsWritten"    INTEGER NOT NULL DEFAULT 0,
      "partialHtml"     TEXT,
      html              TEXT,
      "historyJson"     JSONB NOT NULL DEFAULT '[]'::jsonb,
      "imagesJson"      JSONB,
      "pageImagesJson"  JSONB,
      "originalsJson"   JSONB,
      "slicesJson"      JSONB,
      instruction       TEXT,
      model             TEXT,
      skipped           INTEGER NOT NULL DEFAULT 0,
      "errorMessage"    TEXT,
      "createdAt"       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      "updatedAt"       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      "finishedAt"      TIMESTAMPTZ
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_pdf_html_jobs_user ON pdf_html_jobs ("userId", "createdAt" DESC)`);
  // When the person last opened a finished page in the tool. NULL after a run ends = "ready, not looked at yet": the needs-attention list
  // and the app-wide "your web page is ready" toast use it. Existing rows count as seen.
  await pool.query(`ALTER TABLE pdf_html_jobs ADD COLUMN IF NOT EXISTS "seenAt" TIMESTAMPTZ DEFAULT NOW()`);
  // A job cannot survive a restart (the model call lived in the old process): say so instead of showing it running for ever.
  await pool.query(`UPDATE pdf_html_jobs SET status = CASE WHEN html IS NULL THEN 'failed' ELSE 'done' END,
                      "errorMessage" = 'Stopped part-way because the server restarted (usually a Vault update). ' || CASE WHEN html IS NULL THEN 'Start it again.' ELSE 'The page is as it was before that change; ask again.' END,
                      stage = NULL, "partialHtml" = NULL, "finishedAt" = NOW()
                    WHERE status = 'running'`);
  await pool.query(`DELETE FROM pdf_html_jobs WHERE "createdAt" < NOW() - INTERVAL '7 days'`);

  // Code Map (admin): each analysis of Vault's own source is a background run (services/codeMap/jobs.js). Workspace-wide, so "userId" is
  // only who started it. The job keeps the last 30 runs and deletes older ones outright: they are analysis output, not user content, so
  // they skip the recycle bin on purpose. The partial unique index allows one queued/running run at a time, even for two clicks at once.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS code_map_runs (
      id            SERIAL PRIMARY KEY,
      "userId"      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      status        TEXT NOT NULL DEFAULT 'queued',
      "commitHint"  TEXT,
      summary       JSONB,
      result        JSONB,
      error         TEXT,
      "durationMs"  INTEGER,
      "createdAt"   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      "finishedAt"  TIMESTAMPTZ
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_code_map_runs_created ON code_map_runs ("createdAt" DESC)`);
  // a run cannot survive a restart (the worker lived in the old process); this runs before the one-active index so old rows never block it.
  // Only runs from before this boot: the server already answers while the schema is set up, so a run started in those seconds is live.
  await pool.query(`UPDATE code_map_runs SET status = 'failed', error = 'Stopped by a restart', "finishedAt" = NOW()
                      WHERE status IN ('queued', 'running') AND "createdAt" < $1`, [schemaStartedAt]);
  await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS idx_code_map_runs_one_active ON code_map_runs ((status IN ('queued', 'running'))) WHERE status IN ('queued', 'running')`);
  // Code Map "Context": each briefing built for a Claude conversation (docs/code-map.md "Context"), so an earlier one can be copied again.
  // The last 10 per admin are kept; older ones are deleted outright (they can be rebuilt in seconds, so they skip the recycle bin).
  await pool.query(`
    CREATE TABLE IF NOT EXISTS code_map_briefings (
      id            SERIAL PRIMARY KEY,
      "userId"      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      "generatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      "commitHint"  TEXT,
      "runId"       INTEGER,
      markdown      TEXT NOT NULL,
      chars         INTEGER NOT NULL
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_code_map_briefings_user ON code_map_briefings ("userId", "generatedAt" DESC)`);
  // Code Map "AI review" (services/codeMap/aiReview.js): each review of where the server calls a model and whether plain code would do.
  // Started by an admin's button only (no cron). Workspace-wide like code_map_runs; the last 10 are kept and older ones deleted outright
  // (analysis output, not user content). One running review at a time (partial unique index); a restart fails one left running.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS code_map_ai_reviews (
      id             SERIAL PRIMARY KEY,
      "userId"       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      status         TEXT NOT NULL DEFAULT 'running',
      model          TEXT,
      summary        JSONB,
      result         JSONB,
      error          TEXT,
      "inputTokens"  INTEGER,
      "outputTokens" INTEGER,
      "costUsd"      NUMERIC(10,4),
      "durationMs"   INTEGER,
      "createdAt"    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      "finishedAt"   TIMESTAMPTZ
    )
  `);
  // which review: 'plainCode' (the AI review tab) or 'security' (the Security tab's AI security review); one running at a time across both
  await pool.query(`ALTER TABLE code_map_ai_reviews ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'plainCode'`);
  await pool.query(`UPDATE code_map_ai_reviews SET status = 'failed', error = 'Stopped by a restart', "finishedAt" = NOW()
                      WHERE status = 'running' AND "createdAt" < $1`, [schemaStartedAt]);
  // Code Map Security "live site" checks (services/codeMap/liveCheck.js): headers, HTTPS, CORS and auth probed on the running site when an
  // admin presses the button. Workspace-wide; the last 10 are kept and older ones deleted outright (analysis output, not user content).
  await pool.query(`
    CREATE TABLE IF NOT EXISTS code_map_live_checks (
      id            SERIAL PRIMARY KEY,
      "userId"      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      base          TEXT NOT NULL,
      result        JSONB NOT NULL,
      "durationMs"  INTEGER,
      "createdAt"   TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS idx_code_map_ai_reviews_one_active ON code_map_ai_reviews ((status = 'running')) WHERE status = 'running'`);
  // Code Map → Models check reports (docs/code-map.md "Models"): one row per check, per-tool rows and findings in result. Workspace-wide like
  // code_map_runs; the last 30 are kept and older ones deleted outright (analysis output, not user content, so no recycle bin).
  await pool.query(`
    CREATE TABLE IF NOT EXISTS code_map_model_reports (
      id            SERIAL PRIMARY KEY,
      "userId"      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      result        JSONB NOT NULL,
      "durationMs"  INTEGER,
      "createdAt"   TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_code_map_model_reports_created ON code_map_model_reports ("createdAt" DESC)`);
  // Code Map Models test sets (services/codeMap/models/testSet.js): News digest topics replayed through the current and a candidate model,
  // scored by code checks and a judge model. Started only by the admin's button; the last 10 kept, older ones deleted outright.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS code_map_model_tests (
      id             SERIAL PRIMARY KEY,
      "userId"       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      tool           TEXT NOT NULL,
      status         TEXT NOT NULL DEFAULT 'running',
      current        TEXT,
      candidate      TEXT,
      judge          TEXT,
      summary        JSONB,
      result         JSONB,
      error          TEXT,
      "inputTokens"  INTEGER,
      "outputTokens" INTEGER,
      "costUsd"      NUMERIC(10,4),
      "durationMs"   INTEGER,
      "createdAt"    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      "finishedAt"   TIMESTAMPTZ
    )
  `);
  await pool.query(`UPDATE code_map_model_tests SET status = 'failed', error = 'Stopped by a restart', "finishedAt" = NOW()
                      WHERE status = 'running' AND "createdAt" < $1`, [schemaStartedAt]);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS translate_jobs (
      id                  SERIAL PRIMARY KEY,
      "userId"            INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      filename            TEXT NOT NULL,
      status              TEXT NOT NULL DEFAULT 'pending',
      stage               TEXT,
      progress            INTEGER DEFAULT 0,
      "sourceLanguage"    TEXT,
      "targetLanguage"    TEXT NOT NULL,
      "pageCount"         INTEGER,
      "scannedPageCount"  INTEGER DEFAULT 0,
      "avgOcrConfidence"  FLOAT,
      "glossaryId"        INTEGER REFERENCES translate_glossaries(id) ON DELETE SET NULL,
      "sourceTextJson"    JSONB,
      "translatedTextJson" TEXT,
      "charCount"         INTEGER DEFAULT 0,
      "originalPdf"       BYTEA,
      "translatedPdf"     BYTEA,
      "errorMessage"      TEXT,
      "fileSizeBytes"     INTEGER,
      "createdAt"         TIMESTAMPTZ DEFAULT NOW(),
      "completedAt"       TIMESTAMPTZ
    )
  `);

  // Retention clean-up: each person chooses how long translations are kept (setting translate_keep_days, on My translations:
  // 90, 365, or 0 for "until I delete them"). Default 90 days, as before. Runs on every start-up.
  await pool.query(`
    DELETE FROM translate_jobs j
     WHERE j."createdAt" < NOW() - make_interval(days => COALESCE((
             SELECT CASE WHEN s.value ~ '^[0-9]+$' THEN s.value::int END FROM settings s
              WHERE s."userId" = j."userId" AND s.key = 'translate_keep_days'), 90))
       AND COALESCE((
             SELECT CASE WHEN s.value ~ '^[0-9]+$' THEN s.value::int END FROM settings s
              WHERE s."userId" = j."userId" AND s.key = 'translate_keep_days'), 90) > 0
  `).catch((err) => console.warn('[db] translate retention clean-up skipped:', err.message));

  // Migrate translatedTextJson from JSONB → TEXT if it was created with the old schema
  await pool.query(`
    DO $$ BEGIN
      IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_name='translate_jobs' AND column_name='translatedTextJson'
          AND data_type='jsonb'
      ) THEN
        ALTER TABLE translate_jobs ALTER COLUMN "translatedTextJson" TYPE TEXT USING "translatedTextJson"::text;
      END IF;
    END $$
  `);

  // Add charCount column if missing
  await pool.query(`
    ALTER TABLE translate_jobs ADD COLUMN IF NOT EXISTS "charCount" INTEGER DEFAULT 0
  `);
  await pool.query(`
    ALTER TABLE translate_jobs ADD COLUMN IF NOT EXISTS "intakeAnswers" JSONB
  `);
  await pool.query(`
    ALTER TABLE translate_jobs ADD COLUMN IF NOT EXISTS "proposedGlossaryJson" TEXT
  `);
  await pool.query(`
    ALTER TABLE translate_jobs ADD COLUMN IF NOT EXISTS "qaSummaryJson" TEXT
  `);
  await pool.query(`
    ALTER TABLE translate_jobs ADD COLUMN IF NOT EXISTS "enableReview" BOOLEAN DEFAULT TRUE
  `);
  // Multi-language fan-out: jobs submitted together from one upload share a batchId.
  await pool.query(`
    ALTER TABLE translate_jobs ADD COLUMN IF NOT EXISTS "batchId" TEXT
  `);
  // Native (editable) output for .docx/.xlsx sources — separate from the always-available
  // bilingual/side-by-side PDF, which still uses "translatedPdf".
  await pool.query(`
    ALTER TABLE translate_jobs ADD COLUMN IF NOT EXISTS "translatedFile" BYTEA
  `);
  await pool.query(`
    ALTER TABLE translate_jobs ADD COLUMN IF NOT EXISTS "translatedFileMime" TEXT
  `);
  await pool.query(`
    ALTER TABLE translate_jobs ADD COLUMN IF NOT EXISTS "translatedFileName" TEXT
  `);
  // Upfront cost/character estimate shown before a job is submitted (informational only).
  await pool.query(`
    ALTER TABLE translate_jobs ADD COLUMN IF NOT EXISTS "estimateJson" TEXT
  `);
  // When the job last changed (a stage, a pass, a keep): tells a job that is still working from one stopped by a restart.
  await pool.query(`ALTER TABLE translate_jobs ADD COLUMN IF NOT EXISTS "updatedAt" TIMESTAMPTZ`);
  // Drafts: every version of a translation (pass 1 is the first translation; later passes re-translate it with the person's
  // requirements). The job row holds the version being worked on; Keep this version commits one. See services/translateDraft.js.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS translate_job_passes (
      id                  SERIAL PRIMARY KEY,
      "jobId"             INTEGER NOT NULL REFERENCES translate_jobs(id) ON DELETE CASCADE,
      "userId"            INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      "passNo"            INTEGER NOT NULL,
      status              TEXT NOT NULL DEFAULT 'running',
      stage               TEXT,
      progress            INTEGER DEFAULT 0,
      scope               TEXT NOT NULL DEFAULT 'all',
      "partIndexes"       JSONB,
      requirements        JSONB,
      "changedIndexes"    JSONB,
      "translatedByPage"  JSONB,
      "qaSummary"         JSONB,
      "errorMessage"      TEXT,
      "createdAt"         TIMESTAMPTZ DEFAULT NOW(),
      "completedAt"       TIMESTAMPTZ,
      UNIQUE ("jobId", "passNo")
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_translate_job_passes_user ON translate_job_passes ("userId", "jobId")`);
  // House styles: per language, sets of approved examples kept by an admin for the WHOLE workspace (no "userId" on purpose: like
  // workspace_settings, everyone's translations use them; only admins can change them). See services/translateStyles.js.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS translate_style_sets (
      id             SERIAL PRIMARY KEY,
      "languageCode" TEXT NOT NULL,
      name           TEXT NOT NULL,
      comment        TEXT,
      "createdBy"    INTEGER REFERENCES users(id) ON DELETE SET NULL,
      "updatedBy"    INTEGER REFERENCES users(id) ON DELETE SET NULL,
      "createdAt"    TIMESTAMPTZ DEFAULT NOW(),
      "updatedAt"    TIMESTAMPTZ DEFAULT NOW()
    )
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS translate_style_examples (
      id                 SERIAL PRIMARY KEY,
      "setId"            INTEGER NOT NULL REFERENCES translate_style_sets(id) ON DELETE CASCADE,
      "originalLanguage" TEXT NOT NULL DEFAULT 'en',
      original           TEXT NOT NULL,
      approved           TEXT NOT NULL,
      note               TEXT,
      "sortOrder"        INTEGER DEFAULT 0
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_translate_style_examples_set ON translate_style_examples ("setId", "sortOrder")`);

  // ── Translation memory (exact-match segment reuse + TMX export) ─────────────
  await pool.query(`
    CREATE TABLE IF NOT EXISTS translate_memory (
      id            SERIAL PRIMARY KEY,
      "userId"      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      "sourceLang"  TEXT NOT NULL,
      "targetLang"  TEXT NOT NULL,
      "sourceHash"  TEXT NOT NULL,
      "sourceText"  TEXT NOT NULL,
      "targetText"  TEXT NOT NULL,
      domain        TEXT,
      "hitCount"    INTEGER NOT NULL DEFAULT 0,
      "createdAt"   TIMESTAMPTZ DEFAULT NOW(),
      "updatedAt"   TIMESTAMPTZ DEFAULT NOW()
    )
  `);
  // Indexed on a fixed-length hash, not the raw paragraph text — a long segment can exceed
  // Postgres's btree index row-size limit if indexed directly.
  await pool.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_translate_memory_unique
      ON translate_memory ("userId", "sourceLang", "targetLang", "sourceHash")
  `);

  // ── Guitar Learning Agent ─────────────────────────────────────────────────────
  await pool.query(`
    CREATE TABLE IF NOT EXISTS guitar_songs (
      id              SERIAL PRIMARY KEY,
      "userId"        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      "youtubeUrl"    TEXT,
      title           TEXT,
      artist          TEXT,
      duration        NUMERIC(8,2),
      "keyDetected"   TEXT,
      "capoSuggested" INTEGER DEFAULT 0,
      tuning          TEXT DEFAULT 'E Standard',
      bpm             INTEGER,
      status          TEXT NOT NULL DEFAULT 'pending'
                        CHECK (status IN ('pending','processing','done','failed')),
      "errorMessage"  TEXT,
      "sourceType"    TEXT NOT NULL DEFAULT 'ultimate-guitar'
                        CHECK ("sourceType" IN ('youtube','upload','manual','ultimate-guitar')),
      "audioMime"     TEXT,
      "audioData"     BYTEA,
      "createdAt"     TIMESTAMPTZ DEFAULT NOW(),
      "updatedAt"     TIMESTAMPTZ DEFAULT NOW()
    )
  `);

  // Guitar agent migrations — upload path + nullable YouTube URL
  await pool.query(`
    DO $$ BEGIN
      ALTER TABLE guitar_songs ALTER COLUMN "youtubeUrl" DROP NOT NULL;
    EXCEPTION WHEN others THEN NULL;
    END $$
  `);
  await pool.query(`
    DO $$ BEGIN
      ALTER TABLE guitar_songs ADD COLUMN IF NOT EXISTS "sourceType" TEXT NOT NULL DEFAULT 'youtube';
    EXCEPTION WHEN others THEN NULL;
    END $$
  `);
  await pool.query(`
    DO $$ BEGIN
      ALTER TABLE guitar_songs ADD COLUMN IF NOT EXISTS "audioMime" TEXT;
    EXCEPTION WHEN others THEN NULL;
    END $$
  `);
  await pool.query(`
    DO $$ BEGIN
      ALTER TABLE guitar_songs ADD COLUMN IF NOT EXISTS "audioData" BYTEA;
    EXCEPTION WHEN others THEN NULL;
    END $$
  `);

  // Expand sourceType CHECK to include 'ultimate-guitar'
  await pool.query(`
    DO $$
    DECLARE v TEXT;
    BEGIN
      SELECT constraint_name INTO v
      FROM information_schema.table_constraints
      WHERE table_name='guitar_songs' AND constraint_type='CHECK'
        AND constraint_name ILIKE '%sourcetype%';
      IF v IS NOT NULL THEN
        EXECUTE format('ALTER TABLE guitar_songs DROP CONSTRAINT %I', v);
      END IF;
      ALTER TABLE guitar_songs DROP CONSTRAINT IF EXISTS guitar_songs_source_type_chk;
      ALTER TABLE guitar_songs
        ADD CONSTRAINT guitar_songs_source_type_chk
        CHECK ("sourceType" IN ('youtube','upload','manual','ultimate-guitar'));
    EXCEPTION WHEN others THEN NULL;
    END $$
  `);

  // lyricText + lineIdx for UG chord/lyric chart display
  await pool.query(`
    DO $$ BEGIN
      ALTER TABLE guitar_chord_events ADD COLUMN IF NOT EXISTS "lyricText" TEXT;
    EXCEPTION WHEN others THEN NULL; END $$
  `);
  await pool.query(`
    DO $$ BEGIN
      ALTER TABLE guitar_chord_events ADD COLUMN IF NOT EXISTS "lineIdx" INTEGER;
    EXCEPTION WHEN others THEN NULL; END $$
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS guitar_chord_events (
      id                SERIAL PRIMARY KEY,
      "songId"          INTEGER NOT NULL REFERENCES guitar_songs(id) ON DELETE CASCADE,
      "timestampSec"    NUMERIC(8,3) NOT NULL,
      "chordRoot"       TEXT NOT NULL,
      "chordQuality"    TEXT NOT NULL DEFAULT '',
      "confidenceScore" NUMERIC(4,3),
      "isUserCorrected" BOOLEAN DEFAULT FALSE,
      "sectionName"     TEXT,
      "lyricText"       TEXT,
      "lineIdx"         INTEGER
    )
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS guitar_chord_shapes (
      id                SERIAL PRIMARY KEY,
      "chordName"       TEXT NOT NULL,
      "voicingType"     TEXT DEFAULT 'open',
      "fretPositions"   JSONB NOT NULL,
      "fingerPositions" JSONB,
      "baseFret"        INTEGER DEFAULT 1
    )
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS guitar_user_songs (
      id                  SERIAL PRIMARY KEY,
      "userId"            INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      "songId"            INTEGER NOT NULL REFERENCES guitar_songs(id) ON DELETE CASCADE,
      notes               TEXT,
      "lastPracticedAt"   TIMESTAMPTZ,
      "isFavorite"        BOOLEAN DEFAULT FALSE,
      "transposeOffset"   INTEGER DEFAULT 0,
      "capoOverride"      INTEGER,
      "createdAt"         TIMESTAMPTZ DEFAULT NOW(),
      UNIQUE("userId", "songId")
    )
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS guitar_user_song_loops (
      id              SERIAL PRIMARY KEY,
      "userSongId"    INTEGER NOT NULL REFERENCES guitar_user_songs(id) ON DELETE CASCADE,
      name            TEXT NOT NULL,
      "startTimeSec"  NUMERIC(8,2) NOT NULL,
      "endTimeSec"    NUMERIC(8,2) NOT NULL,
      "createdAt"     TIMESTAMPTZ DEFAULT NOW()
    )
  `);

  // Practice tracking: where each song is (learning / polishing / ready; "rusty" is worked out from lastPracticedAt) and a log of plays
  await pool.query(`ALTER TABLE guitar_user_songs ADD COLUMN IF NOT EXISTS "learnStatus" TEXT NOT NULL DEFAULT 'learning'`);
  await pool.query(`ALTER TABLE guitar_user_songs ADD COLUMN IF NOT EXISTS "rustyAfterDays" INTEGER NOT NULL DEFAULT 14`);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS guitar_practice_sessions (
      id          SERIAL PRIMARY KEY,
      "userId"    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      "songId"    INTEGER NOT NULL REFERENCES guitar_songs(id) ON DELETE CASCADE,
      "loopId"    INTEGER REFERENCES guitar_user_song_loops(id) ON DELETE SET NULL,
      minutes     INTEGER,
      confidence  INTEGER CHECK (confidence BETWEEN 1 AND 5),
      note        TEXT,
      "playedAt"  TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_guitar_practice_user_played ON guitar_practice_sessions ("userId", "playedAt" DESC)`);

  // Tempo trainer: the speed a loop was played cleanly at, so progress (72 -> 96 bpm) can be charted
  await pool.query(`
    CREATE TABLE IF NOT EXISTS guitar_loop_runs (
      id            SERIAL PRIMARY KEY,
      "userId"      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      "loopId"      INTEGER NOT NULL REFERENCES guitar_user_song_loops(id) ON DELETE CASCADE,
      "songId"      INTEGER NOT NULL REFERENCES guitar_songs(id) ON DELETE CASCADE,
      "speedPct"    INTEGER NOT NULL CHECK ("speedPct" BETWEEN 25 AND 150),
      bpm           INTEGER,
      "cleanPasses" INTEGER,
      "playedAt"    TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_guitar_loop_runs_loop ON guitar_loop_runs ("loopId", "playedAt")`);

  // Transition drills: one-minute chord-change scores. chordA/chordB are the pair in alphabetical order (G <-> C is one pair)
  await pool.query(`
    CREATE TABLE IF NOT EXISTS guitar_transition_scores (
      id          SERIAL PRIMARY KEY,
      "userId"    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      "chordA"    TEXT NOT NULL,
      "chordB"    TEXT NOT NULL,
      changes     INTEGER NOT NULL CHECK (changes BETWEEN 0 AND 300),
      seconds     INTEGER NOT NULL DEFAULT 60 CHECK (seconds BETWEEN 10 AND 300),
      "playedAt"  TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_guitar_transition_scores_user ON guitar_transition_scores ("userId", "playedAt" DESC)`);
  // The progression gone round for a score (for example "A>D>E"), when the drill was more than the two chords
  await pool.query(`ALTER TABLE guitar_transition_scores ADD COLUMN IF NOT EXISTS progression TEXT`);

  // Set lists for gig mode, and ear training rounds
  await pool.query(`
    CREATE TABLE IF NOT EXISTS guitar_setlists (
      id          SERIAL PRIMARY KEY,
      "userId"    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name        TEXT NOT NULL,
      "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_guitar_setlists_user ON guitar_setlists ("userId")`);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS guitar_setlist_songs (
      "setlistId" INTEGER NOT NULL REFERENCES guitar_setlists(id) ON DELETE CASCADE,
      "songId"    INTEGER NOT NULL REFERENCES guitar_songs(id) ON DELETE CASCADE,
      position    INTEGER NOT NULL,
      PRIMARY KEY ("setlistId", "songId")
    )
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS guitar_ear_sessions (
      id          SERIAL PRIMARY KEY,
      "userId"    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      mode        TEXT NOT NULL CHECK (mode IN ('chords','numerals','quality','progression','bass')),
      correct     INTEGER NOT NULL CHECK (correct >= 0),
      total       INTEGER NOT NULL CHECK (total BETWEEN 1 AND 100),
      misses      JSONB NOT NULL DEFAULT '{}'::jsonb,
      "playedAt"  TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  // Ear rounds gained three modes after the table first shipped: widen the old two-mode check once
  await pool.query(`
    DO $$ BEGIN
      IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'guitar_ear_sessions_mode_check' AND pg_get_constraintdef(oid) NOT LIKE '%progression%') THEN
        ALTER TABLE guitar_ear_sessions DROP CONSTRAINT guitar_ear_sessions_mode_check;
        ALTER TABLE guitar_ear_sessions ADD CONSTRAINT guitar_ear_sessions_mode_check CHECK (mode IN ('chords','numerals','quality','progression','bass'));
      END IF;
    EXCEPTION WHEN OTHERS THEN NULL; END $$
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_guitar_ear_sessions_user ON guitar_ear_sessions ("userId", "playedAt" DESC)`);

  // Barre chord ladder: one row per ten-second hold, clean (every string rang) or not
  await pool.query(`
    CREATE TABLE IF NOT EXISTS guitar_barre_holds (
      id          SERIAL PRIMARY KEY,
      "userId"    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      stage       TEXT NOT NULL CHECK (stage IN ('two-strings','mini-f','full-f','b-flat','slide-it')),
      clean       BOOLEAN NOT NULL,
      seconds     INTEGER NOT NULL CHECK (seconds BETWEEN 10 AND 60),
      "heldAt"    TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_guitar_barre_holds_user ON guitar_barre_holds ("userId", "heldAt" DESC)`);

  // The chords a player can already play cleanly ("My chords"): drives which songs are playable now and which chord to learn next
  await pool.query(`
    CREATE TABLE IF NOT EXISTS guitar_known_chords (
      "userId"    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      chord       TEXT NOT NULL,
      "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY ("userId", chord)
    )
  `);

  // Milestones reached (worked out from the person's own practice) and "is this normal?" tips they have put away
  await pool.query(`
    CREATE TABLE IF NOT EXISTS guitar_milestones (
      "userId"      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      key           TEXT NOT NULL,
      "achievedAt"  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY ("userId", key)
    )
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS guitar_dismissed_tips (
      "userId"    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      "tipId"     TEXT NOT NULL,
      "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY ("userId", "tipId")
    )
  `);

  // Seed basic open-chord shapes if table is empty
  const shapeCount = await pool.query('SELECT COUNT(*) FROM guitar_chord_shapes');
  if (parseInt(shapeCount.rows[0].count) === 0) {
    const openShapes = [
      { chordName: 'E',  voicingType: 'open', fretPositions: [0,2,2,1,0,0], fingerPositions: [0,2,3,1,0,0], baseFret: 1 },
      { chordName: 'Em', voicingType: 'open', fretPositions: [0,2,2,0,0,0], fingerPositions: [0,2,3,0,0,0], baseFret: 1 },
      { chordName: 'A',  voicingType: 'open', fretPositions: [-1,0,2,2,2,0], fingerPositions: [0,0,1,2,3,0], baseFret: 1 },
      { chordName: 'Am', voicingType: 'open', fretPositions: [-1,0,2,2,1,0], fingerPositions: [0,0,2,3,1,0], baseFret: 1 },
      { chordName: 'D',  voicingType: 'open', fretPositions: [-1,-1,0,2,3,2], fingerPositions: [0,0,0,1,3,2], baseFret: 1 },
      { chordName: 'Dm', voicingType: 'open', fretPositions: [-1,-1,0,2,3,1], fingerPositions: [0,0,0,2,3,1], baseFret: 1 },
      { chordName: 'G',  voicingType: 'open', fretPositions: [3,2,0,0,0,3],  fingerPositions: [3,2,0,0,0,4], baseFret: 1 },
      { chordName: 'C',  voicingType: 'open', fretPositions: [-1,3,2,0,1,0], fingerPositions: [0,3,2,0,1,0], baseFret: 1 },
      { chordName: 'F',  voicingType: 'barre', fretPositions: [1,1,2,3,3,1], fingerPositions: [1,1,2,3,4,1], baseFret: 1 },
      { chordName: 'B',  voicingType: 'barre', fretPositions: [-1,2,4,4,4,2], fingerPositions: [0,1,3,4,4,2], baseFret: 2 },
      { chordName: 'Bm', voicingType: 'barre', fretPositions: [-1,2,4,4,3,2], fingerPositions: [0,1,3,4,2,1], baseFret: 2 },
      { chordName: 'G7', voicingType: 'open', fretPositions: [3,2,0,0,0,1],  fingerPositions: [3,2,0,0,0,1], baseFret: 1 },
      { chordName: 'C7', voicingType: 'open', fretPositions: [-1,3,2,3,1,0], fingerPositions: [0,3,2,4,1,0], baseFret: 1 },
      { chordName: 'D7', voicingType: 'open', fretPositions: [-1,-1,0,2,1,2], fingerPositions: [0,0,0,2,1,3], baseFret: 1 },
      { chordName: 'E7', voicingType: 'open', fretPositions: [0,2,0,1,0,0],  fingerPositions: [0,2,0,1,0,0], baseFret: 1 },
      { chordName: 'A7', voicingType: 'open', fretPositions: [-1,0,2,0,2,0], fingerPositions: [0,0,2,0,3,0], baseFret: 1 },
    ];
    for (const s of openShapes) {
      await pool.query(
        `INSERT INTO guitar_chord_shapes ("chordName","voicingType","fretPositions","fingerPositions","baseFret")
         VALUES ($1,$2,$3,$4,$5)`,
        [s.chordName, s.voicingType, JSON.stringify(s.fretPositions), JSON.stringify(s.fingerPositions), s.baseFret]
      );
    }
  }

  // ── Contract Review ────────────────────────────────────────────────────────
  // Schema per docs/contract-review-spec.md (locked after 4 review rounds +
  // a Round 4 addendum). Stage 1 only: schema, taxonomy/playbook seed, and
  // ContractService's entity CRUD — no extraction/LLM/routes/UI yet.
  const contractTypeCheck = CONTRACT_TYPE_KEYS.map((k) => `'${k}'`).join(',');
  const partyRoleCheck = PARTY_ROLE_KEYS.map((k) => `'${k}'`).join(',');

  await pool.query(`
    CREATE TABLE IF NOT EXISTS contracts (
      id                      SERIAL PRIMARY KEY,
      "userId"                INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      "workspaceId"           INTEGER NULL,
      title                   TEXT NOT NULL,
      "contractType"          VARCHAR(50) NOT NULL DEFAULT 'other'
                                CHECK ("contractType" IN (${contractTypeCheck})),
      "contractTypeRaw"       TEXT NULL,
      status                  VARCHAR(20) NOT NULL DEFAULT 'draft'
                                CHECK (status IN ('draft','executed','expired','terminated')),
      "effectiveDate"         DATE NULL,
      "termLengthMonths"      INTEGER NULL,
      "governingLawCountry"   VARCHAR(2) NULL,
      "governingLawRegion"    TEXT NULL,
      "contractValue"         NUMERIC(14,2) NULL,
      "contractValueCurrency" VARCHAR(3) NULL,
      "legalHold"             BOOLEAN NOT NULL DEFAULT FALSE,
      "crmClientId"           INTEGER NULL REFERENCES clients(id) ON DELETE SET NULL,
      "deletedAt"             TIMESTAMPTZ NULL,
      "createdAt"             TIMESTAMPTZ DEFAULT NOW(),
      "updatedAt"             TIMESTAMPTZ DEFAULT NOW()
    )
  `);
  await pool.query(`ALTER TABLE contracts ADD COLUMN IF NOT EXISTS "crmClientId" INTEGER NULL REFERENCES clients(id) ON DELETE SET NULL`);
  await pool.query(`ALTER TABLE contracts ADD COLUMN IF NOT EXISTS "deletedAt" TIMESTAMPTZ NULL`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_contracts_user ON contracts ("userId")`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_contracts_status ON contracts (status)`);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS contract_parties (
      id                 SERIAL PRIMARY KEY,
      "contractId"       INTEGER NOT NULL REFERENCES contracts(id) ON DELETE CASCADE,
      name               TEXT NOT NULL,
      role               VARCHAR(50) NOT NULL DEFAULT 'other'
                            CHECK (role IN (${partyRoleCheck})),
      "roleRaw"          TEXT NULL,
      "isUser"           BOOLEAN NOT NULL DEFAULT FALSE,
      "confirmedByUser"  BOOLEAN NOT NULL DEFAULT FALSE,
      "crmClientId"      INTEGER NULL REFERENCES clients(id) ON DELETE SET NULL,
      "createdAt"        TIMESTAMPTZ DEFAULT NOW()
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_contract_parties_contract ON contract_parties ("contractId")`);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS contract_documents (
      id                 SERIAL PRIMARY KEY,
      "contractId"       INTEGER NOT NULL REFERENCES contracts(id) ON DELETE CASCADE,
      kind               VARCHAR(20) NOT NULL DEFAULT 'base'
                            CHECK (kind IN ('base','amendment','exhibit','schedule')),
      "parentDocumentId" INTEGER NULL REFERENCES contract_documents(id) ON DELETE SET NULL,
      version            INTEGER NOT NULL DEFAULT 1,
      status             VARCHAR(20) NOT NULL DEFAULT 'draft'
                            CHECK (status IN ('draft','executed','superseded')),
      "executedAt"       TIMESTAMPTZ NULL,
      filename           TEXT NOT NULL,
      "mimeType"         TEXT NOT NULL,
      "storedPath"       TEXT NOT NULL,
      "contentHash"      VARCHAR(64) NOT NULL,
      source             VARCHAR(20) NOT NULL DEFAULT 'upload'
                            CHECK (source IN ('upload','email','esign')),
      "externalId"       TEXT NULL,
      "extractedText"    TEXT NULL,
      "pageMap"          JSONB NULL,
      "ocrUsed"          BOOLEAN NOT NULL DEFAULT FALSE,
      "ocrConfidence"    NUMERIC(5,2) NULL,
      language           VARCHAR(10) NULL,
      "createdAt"        TIMESTAMPTZ DEFAULT NOW()
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_contract_documents_contract ON contract_documents ("contractId")`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_contract_documents_hash ON contract_documents ("contentHash")`);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS contract_reviews (
      id                        SERIAL PRIMARY KEY,
      "documentId"              INTEGER NOT NULL REFERENCES contract_documents(id) ON DELETE CASCADE,
      "userPartyId"             INTEGER NULL REFERENCES contract_parties(id) ON DELETE SET NULL,
      "modelId"                 TEXT NOT NULL,
      "promptVersion"           TEXT NOT NULL,
      "playbookKey"             TEXT NULL,
      "playbookVersion"         TEXT NULL,
      "playbookHash"            VARCHAR(64) NULL,
      "taxonomyVersion"         TEXT NOT NULL,
      "contractTypeEnumVersion" TEXT NOT NULL,
      "detectedContractType"    VARCHAR(50) NULL,
      "detectedContractTypeRaw" TEXT NULL,
      "extractedKeyTerms"       JSONB NULL,
      "segmentationMethod"      VARCHAR(20) NULL CHECK ("segmentationMethod" IN ('numbered','paragraph','llm')),
      status                    VARCHAR(30) NOT NULL DEFAULT 'queued'
                                   CHECK (status IN (
                                     'queued','extracting','segmenting','detecting_type',
                                     'awaiting_role_confirmation','extracting_definitions',
                                     'classifying','scoring','extracting_obligations',
                                     'summarizing','verifying','complete','failed','not_supported'
                                   )),
      "stageProgress"           JSONB NOT NULL DEFAULT '{}',
      "summaryPoints"           JSONB NOT NULL DEFAULT '[]',
      "coverageReport"          JSONB NULL,
      "costUsd"                 NUMERIC(8,4) NULL,
      "errorMessage"            TEXT NULL,
      "createdAt"               TIMESTAMPTZ DEFAULT NOW(),
      "completedAt"             TIMESTAMPTZ NULL
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_contract_reviews_document ON contract_reviews ("documentId")`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_contract_reviews_status ON contract_reviews (status)`);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS contract_review_raw_outputs (
      id              SERIAL PRIMARY KEY,
      "reviewId"      INTEGER NOT NULL REFERENCES contract_reviews(id) ON DELETE CASCADE,
      stage           VARCHAR(30) NOT NULL,
      "modelId"       TEXT NOT NULL,
      "promptVersion" TEXT NOT NULL,
      "rawResponse"   JSONB NOT NULL,
      "createdAt"     TIMESTAMPTZ DEFAULT NOW()
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_contract_raw_outputs_review ON contract_review_raw_outputs ("reviewId")`);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS contract_clause_types (
      id                SERIAL PRIMARY KEY,
      key               VARCHAR(50) NOT NULL,
      label             TEXT NOT NULL,
      description       TEXT NULL,
      "taxonomyVersion" TEXT NOT NULL,
      active            BOOLEAN NOT NULL DEFAULT TRUE,
      UNIQUE (key, "taxonomyVersion")
    )
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS contract_clauses (
      id                    SERIAL PRIMARY KEY,
      "reviewId"            INTEGER NOT NULL REFERENCES contract_reviews(id) ON DELETE CASCADE,
      "lineageId"           UUID NOT NULL,
      ordinal               INTEGER NOT NULL,
      "numberLabel"         TEXT NULL,
      heading               TEXT NULL,
      text                  TEXT NOT NULL,
      "spanStart"           INTEGER NOT NULL,
      "spanEnd"             INTEGER NOT NULL,
      "startPage"           INTEGER NULL,
      "endPage"             INTEGER NULL,
      bbox                  JSONB NULL,
      "clauseTypeId"        INTEGER NULL REFERENCES contract_clause_types(id),
      "riskLevel"           VARCHAR(10) NULL CHECK ("riskLevel" IN ('standard','risky','unclear')),
      "whyItMatters"        TEXT NULL,
      "playbookPositionKey" TEXT NULL,
      "suggestedRedline"    TEXT NULL,
      "crossReferences"     JSONB NOT NULL DEFAULT '[]',
      "verificationStatus"  VARCHAR(20) NULL CHECK ("verificationStatus" IN ('verified_exact','verified_normalized','failed')),
      "priorClauseId"       INTEGER NULL REFERENCES contract_clauses(id) ON DELETE SET NULL,
      "redlineOutcome"      VARCHAR(10) NULL CHECK ("redlineOutcome" IN ('accepted','partial','rejected','changed')),
      "isContextOnly"       BOOLEAN NOT NULL DEFAULT FALSE,
      "isGroupHeading"      BOOLEAN NOT NULL DEFAULT FALSE,
      "createdAt"           TIMESTAMPTZ DEFAULT NOW()
    )
  `);
  await pool.query(`ALTER TABLE contract_clauses ADD COLUMN IF NOT EXISTS "isContextOnly" BOOLEAN NOT NULL DEFAULT FALSE`);
  await pool.query(`ALTER TABLE contract_clauses ADD COLUMN IF NOT EXISTS "isGroupHeading" BOOLEAN NOT NULL DEFAULT FALSE`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_contract_clauses_review ON contract_clauses ("reviewId")`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_contract_clauses_lineage ON contract_clauses ("lineageId")`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_contract_clauses_text_fts ON contract_clauses USING GIN (to_tsvector('english', text))`);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS contract_definitions (
      id                   SERIAL PRIMARY KEY,
      "reviewId"           INTEGER NOT NULL REFERENCES contract_reviews(id) ON DELETE CASCADE,
      term                 TEXT NOT NULL,
      definition           TEXT NOT NULL,
      "quotedText"         TEXT NOT NULL,
      "spanStart"          INTEGER NULL,
      "spanEnd"            INTEGER NULL,
      "verificationStatus" VARCHAR(20) NULL CHECK ("verificationStatus" IN ('verified_exact','verified_normalized','failed'))
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_contract_definitions_review ON contract_definitions ("reviewId")`);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS contract_obligations (
      id                       SERIAL PRIMARY KEY,
      "reviewId"               INTEGER NOT NULL REFERENCES contract_reviews(id) ON DELETE CASCADE,
      "contractId"             INTEGER NOT NULL REFERENCES contracts(id) ON DELETE CASCADE,
      "lineageId"              UUID NOT NULL,
      "obligorPartyId"         INTEGER NULL REFERENCES contract_parties(id) ON DELETE SET NULL,
      type                     VARCHAR(20) NOT NULL
                                  CHECK (type IN ('payment','notice','renewal','delivery','reporting','other')),
      description              TEXT NOT NULL,
      "absoluteDate"           DATE NULL,
      "anchorEvent"            VARCHAR(30) NULL
                                  CHECK ("anchorEvent" IN ('effective_date','renewal_date','invoice_date','termination','custom')),
      "anchorCustomLabel"      TEXT NULL,
      "offsetDays"             INTEGER NULL,
      rrule                    TEXT NULL,
      amount                   NUMERIC(14,2) NULL,
      currency                 VARCHAR(3) NULL,
      "sourceClauseId"         INTEGER NULL REFERENCES contract_clauses(id) ON DELETE SET NULL,
      "quotedText"             TEXT NULL,
      "spanStart"              INTEGER NULL,
      "spanEnd"                INTEGER NULL,
      "verificationStatus"     VARCHAR(20) NULL CHECK ("verificationStatus" IN ('verified_exact','verified_normalized','failed')),
      "supersededByDocumentId" INTEGER NULL REFERENCES contract_documents(id) ON DELETE SET NULL,
      "createdAt"              TIMESTAMPTZ DEFAULT NOW()
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_contract_obligations_contract ON contract_obligations ("contractId")`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_contract_obligations_review ON contract_obligations ("reviewId")`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_contract_obligations_lineage ON contract_obligations ("lineageId")`);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS contract_obligation_tracking (
      id             SERIAL PRIMARY KEY,
      "contractId"   INTEGER NOT NULL REFERENCES contracts(id) ON DELETE CASCADE,
      "lineageId"    UUID NOT NULL,
      "userState"    VARCHAR(20) NULL CHECK ("userState" IN ('handled','dismissed')),
      "linkedTaskId" INTEGER NULL REFERENCES tasks(id) ON DELETE SET NULL,
      "createdAt"    TIMESTAMPTZ DEFAULT NOW(),
      "updatedAt"    TIMESTAMPTZ DEFAULT NOW(),
      UNIQUE ("contractId", "lineageId")
    )
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS contract_corrections (
      id                    SERIAL PRIMARY KEY,
      "userId"              INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      "contractId"          INTEGER NOT NULL REFERENCES contracts(id) ON DELETE CASCADE,
      "clauseId"            INTEGER NULL REFERENCES contract_clauses(id) ON DELETE SET NULL,
      "obligationId"        INTEGER NULL REFERENCES contract_obligations(id) ON DELETE SET NULL,
      "partyId"             INTEGER NULL REFERENCES contract_parties(id) ON DELETE SET NULL,
      "definitionId"        INTEGER NULL REFERENCES contract_definitions(id) ON DELETE SET NULL,
      "lineageId"           UUID NULL,
      "matchedTextSnapshot" TEXT NULL,
      field                 TEXT NOT NULL,
      "modelValue"          TEXT NULL,
      "userValue"           TEXT NULL,
      action                VARCHAR(20) NOT NULL CHECK (action IN ('edit','override','dismiss','accept')),
      note                  TEXT NULL,
      "createdAt"           TIMESTAMPTZ DEFAULT NOW(),
      CONSTRAINT contract_corrections_target_check CHECK (
        "contractId" IS NOT NULL AND
        (("clauseId" IS NOT NULL)::int + ("obligationId" IS NOT NULL)::int +
         ("partyId" IS NOT NULL)::int + ("definitionId" IS NOT NULL)::int) <= 1
      )
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_contract_corrections_clause ON contract_corrections ("clauseId")`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_contract_corrections_obligation ON contract_corrections ("obligationId")`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_contract_corrections_party ON contract_corrections ("partyId")`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_contract_corrections_definition ON contract_corrections ("definitionId")`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_contract_corrections_contract ON contract_corrections ("contractId")`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_contract_corrections_lineage ON contract_corrections ("contractId", "lineageId")`);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS contract_events (
      id             SERIAL PRIMARY KEY,
      "contractId"   INTEGER NOT NULL REFERENCES contracts(id) ON DELETE CASCADE,
      type           VARCHAR(30) NOT NULL,
      "occurredAt"   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      "actorUserId"  INTEGER NULL REFERENCES users(id) ON DELETE SET NULL,
      "documentId"   INTEGER NULL REFERENCES contract_documents(id) ON DELETE SET NULL,
      "obligationId" INTEGER NULL REFERENCES contract_obligations(id) ON DELETE SET NULL,
      payload        JSONB NOT NULL DEFAULT '{}'
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_contract_events_contract ON contract_events ("contractId", "occurredAt" DESC)`);

  // PDF Tools → Fill & Sign: one row per signing. The PDF carries only signingId (hidden in its Info dictionary);
  // the hashes here let the preview say whether the file is still byte-for-byte what was signed.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS pdf_signatures (
      id               SERIAL PRIMARY KEY,
      "signingId"      UUID NOT NULL UNIQUE,
      "userId"         INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      "signerEmail"    TEXT NOT NULL,
      "fileName"       TEXT,
      "originalSha256" CHAR(64) NOT NULL,
      "signedSha256"   CHAR(64) NOT NULL,
      "signedAt"       TIMESTAMPTZ NOT NULL,
      "ipAddress"      TEXT,
      "userAgent"      TEXT,
      placements       INTEGER NOT NULL
    )
  `);

  // Clause taxonomy seed (v1) — idempotent, matches docs/contract-review-spec.md
  const clauseTypeSeed = [
    ['indemnity', 'Indemnity'],
    ['limitation_of_liability', 'Limitation of Liability'],
    ['termination', 'Termination'],
    ['auto_renewal', 'Auto-Renewal'],
    ['payment_terms', 'Payment Terms'],
    ['ip_assignment', 'IP Assignment'],
    ['non_compete', 'Non-Compete'],
    ['non_solicitation', 'Non-Solicitation'],
    ['confidentiality', 'Confidentiality'],
    ['governing_law', 'Governing Law'],
    ['dispute_resolution', 'Dispute Resolution'],
    ['warranties', 'Warranties'],
    ['assignment', 'Assignment'],
    ['force_majeure', 'Force Majeure'],
    ['data_protection', 'Data Protection'],
  ];
  for (const [key, label] of clauseTypeSeed) {
    await pool.query(
      `INSERT INTO contract_clause_types (key, label, "taxonomyVersion")
       VALUES ($1, $2, 'v1') ON CONFLICT (key, "taxonomyVersion") DO NOTHING`,
      [key, label]
    );
  }

  try {
    await require('./services/fitness/library').seedLibrary(pool);
  } catch (err) {
    console.error('[db] fitness library seed failed (will retry next boot):', err.message);
  }

  // Gardens saved by the first server build embedded the tracing picture in the design: move those pictures out (idempotent).
  try {
    await require('./services/gardenImages').migrateEmbeddedPictures(pool, require('./lib/logger'));
  } catch (err) {
    console.error('[db] garden picture migration failed (will retry next boot):', err.message);
  }

  // ── Business Profiler (BIP) ─────────────────────────────────────────────────
  // One profile per person/domain. The assembled profile and each module's raw response are JSONB; a source row is written on every
  // module run so a re-scan keeps its own timestamp and status. No expiry: profiles stay until the person deletes them.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS bip_profiles (
      id                      SERIAL PRIMARY KEY,
      "userId"                INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      domain                  TEXT NOT NULL,
      "businessName"          TEXT,
      status                  VARCHAR(20) NOT NULL DEFAULT 'running'
                                CHECK (status IN ('running', 'done', 'failed')),
      "seedData"              JSONB NOT NULL DEFAULT '{}'::jsonb,
      "enrichmentData"        JSONB NOT NULL DEFAULT '{}'::jsonb,
      "reconciliation"        JSONB NOT NULL DEFAULT '{}'::jsonb,
      cards                   JSONB NOT NULL DEFAULT '{}'::jsonb,
      "decisions"             JSONB NOT NULL DEFAULT '{}'::jsonb,
      error                   TEXT,
      "createdAt"             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      "scannedAt"             TIMESTAMPTZ,
      "updatedAt"             TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS bip_profiles_user_idx ON bip_profiles ("userId", "scannedAt" DESC)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS bip_profiles_domain_idx ON bip_profiles ("userId", lower(domain))`);
  // The CRM client this profile is filed under (made from it, or picked); shown on that client's page. Notes link back by their text.
  await pool.query(`ALTER TABLE bip_profiles ADD COLUMN IF NOT EXISTS "clientId" INTEGER REFERENCES clients(id) ON DELETE SET NULL`);
  await pool.query(`CREATE INDEX IF NOT EXISTS bip_profiles_client_idx ON bip_profiles ("userId", "clientId")`);
  // The written summary (services/bip/summary.js): { text, model, generatedAt, unverifiedFigures }; null until written.
  await pool.query(`ALTER TABLE bip_profiles ADD COLUMN IF NOT EXISTS summary JSONB`);
  // Questions asked about a profile and their answers, kept only when the person presses Save (services/bip/ask.js).
  await pool.query(`
    CREATE TABLE IF NOT EXISTS bip_qa (
      id                  SERIAL PRIMARY KEY,
      "userId"            INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      "profileId"         INTEGER NOT NULL REFERENCES bip_profiles(id) ON DELETE CASCADE,
      question            TEXT NOT NULL,
      answer              TEXT NOT NULL,
      model               TEXT,
      "unverifiedFigures" JSONB NOT NULL DEFAULT '[]'::jsonb,
      "createdAt"         TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS bip_qa_profile_idx ON bip_qa ("userId", "profileId", "createdAt" DESC)`);
  // Skill Scanner (admin): saved SkillSpector scans of agent skills/plugins; `report` is the normalised result (docs/skill-scan.md).
  await pool.query(`
    CREATE TABLE IF NOT EXISTS skill_scans (
      id               SERIAL PRIMARY KEY,
      "userId"         INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      source           TEXT NOT NULL,
      "sourceType"     VARCHAR(10) NOT NULL CHECK ("sourceType" IN ('github', 'zip')),
      "fileName"       TEXT,
      mode             VARCHAR(10) NOT NULL DEFAULT 'static' CHECK (mode IN ('static', 'deep')),
      recursive        BOOLEAN NOT NULL DEFAULT FALSE,
      model            TEXT,
      status           VARCHAR(10) NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'done', 'failed')),
      score            INTEGER,
      severity         TEXT,
      recommendation   TEXT,
      "issueCount"     INTEGER,
      "exitCode"       INTEGER,
      report           JSONB,
      error            TEXT,
      "createdAt"      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      "finishedAt"     TIMESTAMPTZ
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS skill_scans_user_idx ON skill_scans ("userId", "createdAt" DESC)`);
  // PC Link (services/pcLink, docs/pc-link.md): the one connection between Vault and the owner's PC that every app uses. One PC per
  // person (a new key replaces the old one); the key is stored only as a SHA-256 hash. tools = the tool names the PC said it allows.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS pc_link_devices (
      id              SERIAL PRIMARY KEY,
      "userId"        INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
      "tokenHash"     TEXT NOT NULL UNIQUE,
      hostname        TEXT,
      "agentVersion"  TEXT,
      tools           JSONB NOT NULL DEFAULT '[]',
      "createdAt"     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      "lastSeenAt"    TIMESTAMPTZ
    )
  `);
  // One row per job sent to the PC. args/result are emptied an hour after the job ends (they can hold whole files); the row stays as the log.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS pc_link_jobs (
      id              SERIAL PRIMARY KEY,
      "userId"        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      tool            TEXT NOT NULL,
      args            JSONB NOT NULL DEFAULT '{}',
      summary         TEXT,
      source          TEXT,
      status          VARCHAR(10) NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'done', 'failed', 'expired')),
      result          JSONB,
      error           TEXT,
      "createdAt"     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      "expiresAt"     TIMESTAMPTZ NOT NULL,
      "startedAt"     TIMESTAMPTZ,
      "finishedAt"    TIMESTAMPTZ
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS pc_link_jobs_user_status_idx ON pc_link_jobs ("userId", status, id)`);
  // Skills (routes/skills.js, docs/skills.md): the master copy of the owner's Claude Code SKILL.md files; the browser writes them to the PC.
  // "updatedAt" > "savedToPcAt" (or no "savedToPcAt") means an edit not yet on the PC.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS skills (
      id              SERIAL PRIMARY KEY,
      "userId"        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      path            TEXT NOT NULL,
      content         TEXT NOT NULL,
      "updatedAt"     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      "savedToPcAt"   TIMESTAMPTZ,
      UNIQUE ("userId", path)
    )
  `);
  // changes made on the PC (Claude Code, plugin updates) arrive through PC Link's skills watcher (routes/skills.js onEvent)
  await pool.query(`ALTER TABLE skills ADD COLUMN IF NOT EXISTS "changedOnPcAt" TIMESTAMPTZ`);
  await pool.query(`ALTER TABLE skills ADD COLUMN IF NOT EXISTS "deletedOnPcAt" TIMESTAMPTZ`);
  // the plain-English purpose shown by the page's Purpose button (light model, once per version of the text: purposeHash = sha256 of content)
  await pool.query(`ALTER TABLE skills ADD COLUMN IF NOT EXISTS purpose JSONB`);
  await pool.query(`ALTER TABLE skills ADD COLUMN IF NOT EXISTS "purposeHash" TEXT`);
  // every version of every skill, where it came from: vault (edited here), pc (changed on the PC), import; 50 kept per skill
  await pool.query(`
    CREATE TABLE IF NOT EXISTS skill_versions (
      id              SERIAL PRIMARY KEY,
      "userId"        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      "skillId"       INTEGER NOT NULL REFERENCES skills(id) ON DELETE CASCADE,
      content         TEXT,
      source          VARCHAR(10) NOT NULL CHECK (source IN ('vault', 'pc', 'import')),
      note            TEXT,
      "createdAt"     TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS skill_versions_skill_idx ON skill_versions ("skillId", id DESC)`);
  // the plain-English explanation in context (services/skillScan/summary.js): { overview, reading, readingReason, groups, nextSteps, model, generatedAt }
  await pool.query(`ALTER TABLE skill_scans ADD COLUMN IF NOT EXISTS summary JSONB`);
  // how long a scan took and how big it was, for the estimate shown before and during the next scan
  await pool.query(`ALTER TABLE skill_scans ADD COLUMN IF NOT EXISTS "durationMs" INTEGER`);
  await pool.query(`ALTER TABLE skill_scans ADD COLUMN IF NOT EXISTS "skillCount" INTEGER`);
  await pool.query(`ALTER TABLE skill_scans ADD COLUMN IF NOT EXISTS "fileCount" INTEGER`);
  // tokens and estimated USD for the scan (deep: SkillSpector's own calls) plus every explanation written for it
  await pool.query(`ALTER TABLE skill_scans ADD COLUMN IF NOT EXISTS "tokensIn" BIGINT`);
  await pool.query(`ALTER TABLE skill_scans ADD COLUMN IF NOT EXISTS "tokensOut" BIGINT`);
  await pool.query(`ALTER TABLE skill_scans ADD COLUMN IF NOT EXISTS "costUsd" REAL`);
  // a scan cut off by a restart can never finish: show it as failed rather than running for ever
  await pool.query(`UPDATE skill_scans SET status = 'failed', error = 'The server restarted while this scan was running. Run it again.', "finishedAt" = NOW() WHERE status = 'running'`);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS bip_sources (
      id                      SERIAL PRIMARY KEY,
      "profileId"             INTEGER NOT NULL REFERENCES bip_profiles(id) ON DELETE CASCADE,
      "userId"                INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name                    TEXT NOT NULL,
      status                  VARCHAR(20) NOT NULL,
      reason                  TEXT,
      error                   TEXT,
      data                    JSONB,
      "rawResponse"           JSONB,
      "checkedAt"             TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS bip_sources_profile_idx ON bip_sources ("profileId", name, "checkedAt" DESC)`);

  // DNS Lookup: every lookup the person ran, with the answer as it was shown (docs/dns-lookup.md). Deletes go to the recycle bin.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS dns_lookups (
      id          SERIAL PRIMARY KEY,
      "userId"    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      kind        VARCHAR(10) NOT NULL CHECK (kind IN ('records', 'email')),
      name        TEXT NOT NULL,
      resolver    VARCHAR(20),
      result      JSONB NOT NULL,
      "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS dns_lookups_user_idx ON dns_lookups ("userId", "createdAt" DESC)`);

  // Geo-check (docs/geo-check.md): a page captured as visitors in several countries see it, through a residential proxy. One run =
  // one address, several countries x screens; each capture's picture is an attachment (entityType 'geo-capture') on the upload volume.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS geo_check_runs (
      id              SERIAL PRIMARY KEY,
      "userId"        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      url             TEXT NOT NULL,
      label           TEXT,
      settings        JSONB NOT NULL,
      status          VARCHAR(12) NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'done', 'failed', 'stopped')),
      stage           TEXT,
      progress        INTEGER NOT NULL DEFAULT 0,
      "capturesDone"  INTEGER NOT NULL DEFAULT 0,
      "capturesTotal" INTEGER NOT NULL DEFAULT 0,
      "bytesTotal"    BIGINT NOT NULL DEFAULT 0,
      diff            JSONB,
      summary         TEXT,
      "summaryModel"  TEXT,
      "errorMessage"  TEXT,
      "createdAt"     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      "finishedAt"    TIMESTAMPTZ,
      "seenAt"        TIMESTAMPTZ DEFAULT NOW()
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS geo_check_runs_user_idx ON geo_check_runs ("userId", "createdAt" DESC)`);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS geo_check_captures (
      id              SERIAL PRIMARY KEY,
      "runId"         INTEGER NOT NULL REFERENCES geo_check_runs(id) ON DELETE CASCADE,
      "userId"        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      country         CHAR(2) NOT NULL,
      "deviceId"      TEXT NOT NULL,
      width           INTEGER NOT NULL,
      height          INTEGER NOT NULL,
      status          VARCHAR(10) NOT NULL CHECK (status IN ('ok', 'failed', 'blocked')),
      "exitCountry"   CHAR(2),
      verified        BOOLEAN NOT NULL DEFAULT FALSE,
      "httpStatus"    INTEGER,
      "finalUrl"      TEXT,
      "htmlLang"      TEXT,
      title           TEXT,
      extract         JSONB,
      cut             BOOLEAN NOT NULL DEFAULT FALSE,
      bytes           BIGINT NOT NULL DEFAULT 0,
      "attachmentId"  INTEGER REFERENCES attachments(id) ON DELETE SET NULL,
      error           TEXT,
      "capturedAt"    TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS geo_check_captures_run_idx ON geo_check_captures ("runId")`);
  // A run cannot survive a restart (its browser lived in the old process): say so instead of showing it running for ever.
  await pool.query(`UPDATE geo_check_runs SET status = 'stopped', stage = NULL, "finishedAt" = NOW(),
                      "errorMessage" = 'Stopped part-way because the server restarted (usually a Vault update). The countries already done are kept.'
                    WHERE status = 'running'`);

  // Design Lifter (docs/design-lifter.md): the design system of a site the owner likes, read from its rendered pages (or from uploaded
  // screenshots). One design = one source; each capture is one page at one width (or one uploaded screenshot), its picture an attachment
  // (entityType 'dl-capture'). Integer ids like the rest of Vault (attachments."entityId" is an INTEGER).
  await pool.query(`
    CREATE TABLE IF NOT EXISTS dl_designs (
      id             SERIAL PRIMARY KEY,
      "userId"       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name           TEXT NOT NULL,
      "sourceKind"   TEXT NOT NULL CHECK ("sourceKind" IN ('url', 'screenshots')),
      "sourceUrl"    TEXT,
      status         TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'capturing', 'measuring', 'analysing', 'ready', 'failed')),
      stage          TEXT,
      progress       INTEGER NOT NULL DEFAULT 0,
      tokens         JSONB,
      analysis       JSONB,
      "fontSwaps"    JSONB NOT NULL DEFAULT '[]'::jsonb,
      "designMd"     TEXT,
      "tokensCss"    TEXT,
      "textSamples"  JSONB NOT NULL DEFAULT '[]'::jsonb,
      "errorMessage" TEXT,
      "createdAt"    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      "updatedAt"    TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS dl_designs_user_idx ON dl_designs ("userId", "updatedAt" DESC)`);
  // M2: what the analysis cost (model, tokens in and out, calls, dollars), of the latest run, shown on the design
  await pool.query(`ALTER TABLE dl_designs ADD COLUMN IF NOT EXISTS "analysisUsage" JSONB`);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS dl_captures (
      id             SERIAL PRIMARY KEY,
      "designId"     INTEGER NOT NULL REFERENCES dl_designs(id) ON DELETE CASCADE,
      "userId"       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      "pageUrl"      TEXT,
      "pageRole"     TEXT NOT NULL CHECK ("pageRole" IN ('home', 'internal', 'screenshot')),
      width          INTEGER,
      height         INTEGER,
      cut            BOOLEAN NOT NULL DEFAULT FALSE,
      "attachmentId" INTEGER REFERENCES attachments(id) ON DELETE SET NULL,
      computed       JSONB,
      error          TEXT,
      "sortOrder"    INTEGER NOT NULL DEFAULT 0,
      "createdAt"    TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS dl_captures_design_idx ON dl_captures ("designId")`);
  // A capture's browser lived in the old process: say so instead of showing it running for ever.
  await pool.query(`UPDATE dl_designs SET status = 'failed', stage = NULL,
                      "errorMessage" = 'Stopped part-way because the server restarted (usually a Vault update). Capture it again, or press Re-analyse if the pages were captured.'
                    WHERE status IN ('pending', 'capturing', 'measuring', 'analysing')`);
  // M3: projects (a brief + pages built in a design's style), pages and every version of each page. Integer ids like the rest of the tool.
  // imageMap, repo and plan columns are for M4-M5. currentVersionId is a plain integer (no foreign key: pages and versions point at each other).
  await pool.query(`
    CREATE TABLE IF NOT EXISTS dl_projects (
      id             SERIAL PRIMARY KEY,
      "userId"       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      "designId"     INTEGER NOT NULL REFERENCES dl_designs(id) ON DELETE CASCADE,
      name           TEXT NOT NULL,
      brief          JSONB NOT NULL DEFAULT '{}'::jsonb,
      "imageMap"     JSONB NOT NULL DEFAULT '{}'::jsonb,
      "repoFullName" TEXT,
      "repoBranch"   TEXT,
      "lastPushSha"  TEXT,
      "lastPushedAt" TIMESTAMPTZ,
      "planId"       INTEGER,
      "createdAt"    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      "updatedAt"    TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS dl_projects_user_idx ON dl_projects ("userId", "updatedAt" DESC)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS dl_projects_design_idx ON dl_projects ("designId")`);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS dl_pages (
      id                 SERIAL PRIMARY KEY,
      "projectId"        INTEGER NOT NULL REFERENCES dl_projects(id) ON DELETE CASCADE,
      "userId"           INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      "pageType"         TEXT NOT NULL,
      title              TEXT NOT NULL,
      slug               TEXT NOT NULL,
      prompt             TEXT NOT NULL DEFAULT '',
      "currentVersionId" INTEGER,
      status             TEXT NOT NULL DEFAULT 'building',
      stage              TEXT,
      progress           INTEGER NOT NULL DEFAULT 0,
      "errorMessage"     TEXT,
      "sortOrder"        INTEGER NOT NULL DEFAULT 0,
      "createdAt"        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      "updatedAt"        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE ("projectId", slug)
    )
  `);
  await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS dl_pages_one_home ON dl_pages ("projectId") WHERE "pageType" = 'home'`);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS dl_page_versions (
      id              SERIAL PRIMARY KEY,
      "pageId"        INTEGER NOT NULL REFERENCES dl_pages(id) ON DELETE CASCADE,
      "userId"        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      "versionNo"     INTEGER NOT NULL,
      html            TEXT NOT NULL,
      "changeRequest" TEXT,
      reason          TEXT NOT NULL DEFAULT 'build' CHECK (reason IN ('build', 'change', 'chrome-sync', 'restore')),
      warnings        JSONB NOT NULL DEFAULT '[]'::jsonb,
      model           TEXT,
      "inputTokens"   INTEGER,
      "outputTokens"  INTEGER,
      "costUsd"       NUMERIC(10, 4),
      "createdAt"     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE ("pageId", "versionNo")
    )
  `);
  await pool.query(`UPDATE dl_pages SET status = 'failed', stage = NULL,
                      "errorMessage" = 'Stopped part-way because the server restarted (usually a Vault update). ' || CASE WHEN "currentVersionId" IS NULL THEN 'Build it again.' ELSE 'The page is as it was before; ask again.' END
                    WHERE status = 'building'`);

  // HTML Content Check (docs/html-content-check.md): was a requested set of edits made to a web page? A job is one page (and, for kind
  // 'request', the change request split into lines); round 0 is the page as first fetched, each later round one re-check. Kinds and
  // statuses are checked in code (server/services/htmlContentCheck/jobs.js), not by CHECK, so later kinds need no migration.
  // Refs (R1, R2...) follow the list order until the first client report freezes them ("refsLockedAt"); after that a ref is never changed
  // or reused, and "refCounter" (the highest number ever issued) gives the next one.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS content_check_jobs (
      id              SERIAL PRIMARY KEY,
      "userId"        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      kind            TEXT NOT NULL DEFAULT 'request',
      name            TEXT NOT NULL,
      url             TEXT NOT NULL,
      "requestText"   TEXT,
      "previousText"  TEXT,
      "clientId"      INTEGER REFERENCES clients(id) ON DELETE SET NULL,
      "ticketId"      INTEGER REFERENCES tickets(id) ON DELETE SET NULL,
      "fetchMode"     TEXT NOT NULL DEFAULT 'auto',
      status          TEXT NOT NULL DEFAULT 'open',
      settings        JSONB NOT NULL DEFAULT '{}'::jsonb,
      "refCounter"    INTEGER NOT NULL DEFAULT 0,
      "refsLockedAt"  TIMESTAMPTZ,
      "createdAt"     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      "updatedAt"     TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS content_check_jobs_user_idx ON content_check_jobs ("userId", "updatedAt" DESC)`);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS content_check_items (
      id              SERIAL PRIMARY KEY,
      "jobId"         INTEGER NOT NULL REFERENCES content_check_jobs(id) ON DELETE CASCADE,
      "userId"        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      ref             TEXT NOT NULL,
      kind            TEXT NOT NULL DEFAULT 'request_line',
      "lineText"      TEXT NOT NULL,
      source          TEXT NOT NULL DEFAULT 'request',
      position        INTEGER NOT NULL DEFAULT 0,
      "createdAt"     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE ("jobId", ref)
    )
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS content_check_rounds (
      id              SERIAL PRIMARY KEY,
      "jobId"         INTEGER NOT NULL REFERENCES content_check_jobs(id) ON DELETE CASCADE,
      "userId"        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      number          INTEGER NOT NULL,
      "fetchedAt"     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      "finalUrl"      TEXT,
      "fetchedVia"    TEXT NOT NULL,
      snapshot        JSONB NOT NULL,
      results         JSONB NOT NULL DEFAULT '{}'::jsonb,
      status          TEXT NOT NULL DEFAULT 'ready',
      error           TEXT,
      UNIQUE ("jobId", number)
    )
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS content_check_client_notes (
      id              SERIAL PRIMARY KEY,
      "jobId"         INTEGER NOT NULL REFERENCES content_check_jobs(id) ON DELETE CASCADE,
      "userId"        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      "roundNumber"   INTEGER NOT NULL,
      "itemId"        INTEGER REFERENCES content_check_items(id) ON DELETE SET NULL,
      ref             TEXT,
      text            TEXT NOT NULL,
      "newWording"    TEXT,
      source          TEXT NOT NULL,
      confirmed       BOOLEAN NOT NULL DEFAULT FALSE,
      status          TEXT NOT NULL DEFAULT 'open',
      "attachmentId"  INTEGER REFERENCES attachments(id) ON DELETE SET NULL,
      "createdAt"     TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS content_check_client_notes_job_idx ON content_check_client_notes ("jobId")`);
  // Milestone 2: the page as fetched, gzipped, so a better reader can re-read an old round (never put in the recycle-bin copy); and a
  // failed round has no snapshot, only its error.
  await pool.query(`ALTER TABLE content_check_rounds ADD COLUMN IF NOT EXISTS "rawHtml" BYTEA`);
  await pool.query(`ALTER TABLE content_check_rounds ALTER COLUMN snapshot DROP NOT NULL`);
  // Milestone 4b: a job holds several pages (one change request often covers several pages of a site). Each existing job's address
  // becomes its page 1. A round reads every page: one row per page in content_check_rounds, sharing the round number, each with its own
  // snapshot, changes and links. Request lines may belong to a page (or to none: matched against every page) and carry the "Under …"
  // label they were pasted under; their kind is request_line, held_over (shown, never checked) or keep (warned if the text changes).
  await pool.query(`
    CREATE TABLE IF NOT EXISTS content_check_pages (
      id              SERIAL PRIMARY KEY,
      "jobId"         INTEGER NOT NULL REFERENCES content_check_jobs(id) ON DELETE CASCADE,
      "userId"        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      url             TEXT NOT NULL,
      label           TEXT,
      position        INTEGER NOT NULL DEFAULT 0,
      "fetchMode"     TEXT NOT NULL DEFAULT 'auto',
      "createdAt"     TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS content_check_pages_job_idx ON content_check_pages ("jobId", position)`);
  await pool.query(`INSERT INTO content_check_pages ("jobId", "userId", url, position, "fetchMode")
                    SELECT j.id, j."userId", j.url, 0, j."fetchMode" FROM content_check_jobs j
                     WHERE NOT EXISTS (SELECT 1 FROM content_check_pages p WHERE p."jobId" = j.id)`);
  await pool.query(`ALTER TABLE content_check_items ADD COLUMN IF NOT EXISTS "pageId" INTEGER REFERENCES content_check_pages(id) ON DELETE SET NULL`);
  await pool.query(`ALTER TABLE content_check_items ADD COLUMN IF NOT EXISTS section TEXT`);
  await pool.query(`ALTER TABLE content_check_rounds ADD COLUMN IF NOT EXISTS "pageId" INTEGER REFERENCES content_check_pages(id) ON DELETE CASCADE`);
  await pool.query(`UPDATE content_check_rounds r SET "pageId" = (SELECT p.id FROM content_check_pages p WHERE p."jobId" = r."jobId" ORDER BY p.position, p.id LIMIT 1)
                     WHERE r."pageId" IS NULL`);
  await pool.query(`ALTER TABLE content_check_rounds DROP CONSTRAINT IF EXISTS "content_check_rounds_jobId_number_key"`);
  await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS content_check_rounds_job_number_page_idx ON content_check_rounds ("jobId", number, "pageId")`);
  // Milestone 5: the person's own approval of a request line in a round (never the AI's): approved (goes on the client report) or
  // needs_work (back to the developer). One per line per round; a later round starts with none.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS content_check_approvals (
      id              SERIAL PRIMARY KEY,
      "jobId"         INTEGER NOT NULL REFERENCES content_check_jobs(id) ON DELETE CASCADE,
      "userId"        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      "roundNumber"   INTEGER NOT NULL,
      "itemId"        INTEGER NOT NULL REFERENCES content_check_items(id) ON DELETE CASCADE,
      status          TEXT NOT NULL,
      note            TEXT,
      "updatedAt"     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE ("jobId", "roundNumber", "itemId")
    )
  `);
  // Rework R2: decisions belong to the job and carry over between checks. A request line: approved / question (with the fingerprints of
  // its linked changes when decided, so a later change to them shows as "was approved, now changed"). An unrequested change, by its
  // fingerprint on its page: mine (intentional) / question / expected. Replaces content_check_approvals (kept, no longer written).
  await pool.query(`
    CREATE TABLE IF NOT EXISTS content_check_decisions (
      id              SERIAL PRIMARY KEY,
      "jobId"         INTEGER NOT NULL REFERENCES content_check_jobs(id) ON DELETE CASCADE,
      "userId"        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      "itemId"        INTEGER REFERENCES content_check_items(id) ON DELETE CASCADE,
      "pageId"        INTEGER REFERENCES content_check_pages(id) ON DELETE CASCADE,
      fp              TEXT,
      status          TEXT NOT NULL,
      note            TEXT,
      fps             JSONB,
      "roundNumber"   INTEGER,
      "decidedAt"     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CHECK (("itemId" IS NOT NULL AND fp IS NULL) OR ("itemId" IS NULL AND fp IS NOT NULL AND "pageId" IS NOT NULL))
    )
  `);
  await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS content_check_decisions_line_idx ON content_check_decisions ("jobId", "itemId") WHERE "itemId" IS NOT NULL`);
  await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS content_check_decisions_change_idx ON content_check_decisions ("jobId", "pageId", fp) WHERE fp IS NOT NULL`);
  // one-time move of the old per-round approvals (the latest per line; needs_work becomes question); marked so a cleared decision is not
  // brought back on the next boot
  await moveOldApprovals(pool);

  // Games (docs/games.md): one row per person per game, the game's saved progress and stats, so phone and PC share them
  await pool.query(`
    CREATE TABLE IF NOT EXISTS game_saves (
      "userId"    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      game        TEXT NOT NULL,
      state       JSONB NOT NULL DEFAULT '{}',
      stats       JSONB NOT NULL DEFAULT '{}',
      "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY ("userId", game)
    )
  `);

  console.log('[db] Schema ready');
}

// ── Startup ───────────────────────────────────────────────────────────────────

pool.query('SELECT NOW()')
  .then(() => {
    console.log('[db] PostgreSQL connected');
    return initSchema();
  })
  .catch(err => {
    console.error('[db] PostgreSQL startup failed:', err.message);
    process.exit(1);
  });

// Rework R2: the old per-round approvals move once into content_check_decisions (the latest per line; needs_work becomes question).
// Marked as moved, so a decision cleared later is not brought back on the next boot. Exported for its test.
async function moveOldApprovals(db) {
  await db.query(`ALTER TABLE content_check_approvals ADD COLUMN IF NOT EXISTS "movedAt" TIMESTAMPTZ`);
  await db.query(`
    INSERT INTO content_check_decisions ("jobId", "userId", "itemId", status, note, "roundNumber", "decidedAt")
    SELECT DISTINCT ON ("jobId", "itemId") "jobId", "userId", "itemId", CASE status WHEN 'needs_work' THEN 'question' ELSE status END, note, "roundNumber", "updatedAt"
      FROM content_check_approvals WHERE "movedAt" IS NULL ORDER BY "jobId", "itemId", "roundNumber" DESC
    ON CONFLICT ("jobId", "itemId") WHERE "itemId" IS NOT NULL DO NOTHING
  `);
  await db.query(`UPDATE content_check_approvals SET "movedAt" = NOW() WHERE "movedAt" IS NULL`);
}

module.exports = { pool, initSchema, moveOldApprovals, CONTRACT_TYPE_KEYS, PARTY_ROLE_KEYS };
