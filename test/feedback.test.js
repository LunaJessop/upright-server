import assert from "node:assert/strict";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { after, afterEach, before, describe, it } from "node:test";

process.env.DATABASE_URL =
  "postgres://user:pass@127.0.0.1:5432/upright_feedback_test";
process.env.JWT_SECRET = "test-jwt-secret-not-for-production";
process.env.PLATFORM_ADMIN_EMAILS = "admin@example.com";
process.env.VERCEL = "1";

const { pool } = await import("../lib/db.js");
const { default: app } = await import("../index.js");
const { signAuthToken } = await import("../lib/auth.js");
const {
  createFeedback,
  listAdminFeedback,
  updateAdminFeedbackStatus,
} = await import("../api-functions/feedback.js");

pool.options.connectionTimeoutMillis = 500;

const memberUser = {
  id: 8,
  client_id: 4,
  email: "ada@soap.test",
  role: "user",
  active: true,
  token_version: 1,
  client_active: true,
};

const adminUser = {
  id: 1,
  client_id: 1,
  email: "admin@example.com",
  role: "founder",
  active: true,
  token_version: 1,
  client_active: true,
};

function memberAuth() {
  return { userId: 8, clientId: 4, email: "ada@soap.test", role: "user" };
}

function validBody(overrides = {}) {
  return {
    overall_rating: 5,
    likely_to_use: 4,
    likely_to_share: 3,
    comments: "More notes",
    ...overrides,
  };
}

function feedbackRow(overrides = {}) {
  return {
    id: 15,
    client_id: 4,
    user_id: 8,
    company_name: "Soap Co",
    user_name: "Ada Lovelace",
    user_email: "ada@soap.test",
    overall_rating: 5,
    likely_to_use: 4,
    likely_to_share: 3,
    comments: "More notes",
    status: "new",
    reviewed_at: null,
    archived_at: null,
    created_at: "2026-12-08T12:00:00.000Z",
    ...overrides,
  };
}

function mockRes() {
  return {
    statusCode: 200,
    body: undefined,
    headers: {},
    locals: {},
    setHeader(name, value) {
      this.headers[name] = value;
      return this;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
}

function install(handler) {
  const queries = [];
  pool.query = async (sql, params = []) => {
    const text = String(sql);
    queries.push({ sql: text, params });
    return handler(text, params);
  };
  return queries;
}

function sessionFor(id) {
  if (Number(id) === 1) return { ...adminUser };
  if (Number(id) === 8) return { ...memberUser };
  return null;
}

function submitterRow() {
  return {
    company_name: "Soap Co",
    user_name: "Ada Lovelace",
    user_email: "ada@soap.test",
  };
}

let server;
let base;

before(async () => {
  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  base = `http://127.0.0.1:${port}`;
});

after(async () => {
  server.closeAllConnections?.();
  await new Promise((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
  });
  await pool.end();
});

afterEach(async () => {
  await new Promise((resolve) => setImmediate(resolve));
});

async function send(method, path, { token, body } = {}) {
  const headers = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers["content-type"] = "application/json";
  const response = await fetch(`${base}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return {
    status: response.status,
    json: text ? JSON.parse(text) : null,
  };
}

describe("feedback sql", () => {
  it("is safe to run more than once and checks ratings, comments, and status", () => {
    const sql = readFileSync(new URL("../scripts/sql/user-feedback.sql", import.meta.url), "utf8");
    assert.match(sql, /CREATE TABLE IF NOT EXISTS user_feedback/);
    assert.match(sql, /id SERIAL PRIMARY KEY/);
    assert.match(sql, /client_id INTEGER NOT NULL REFERENCES clients\(id\) ON DELETE CASCADE/);
    assert.match(sql, /user_id INTEGER NOT NULL REFERENCES users\(id\) ON DELETE CASCADE/);
    assert.match(sql, /company_name TEXT NOT NULL/);
    assert.match(sql, /user_name TEXT NOT NULL/);
    assert.match(sql, /user_email TEXT NOT NULL/);
    assert.match(sql, /overall_rating SMALLINT NOT NULL CHECK \(overall_rating BETWEEN 1 AND 5\)/);
    assert.match(sql, /likely_to_use SMALLINT NOT NULL CHECK \(likely_to_use BETWEEN 1 AND 5\)/);
    assert.match(sql, /likely_to_share SMALLINT NOT NULL CHECK \(likely_to_share BETWEEN 1 AND 5\)/);
    assert.match(sql, /comments TEXT CHECK \(comments IS NULL OR char_length\(comments\) <= 5000\)/);
    assert.match(sql, /status TEXT NOT NULL DEFAULT 'new' CHECK \(status IN \('new', 'reviewed', 'archived'\)\)/);
    assert.match(sql, /reviewed_at TIMESTAMPTZ/);
    assert.match(sql, /archived_at TIMESTAMPTZ/);
    assert.match(sql, /created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP/);
    assert.match(
      sql,
      /CREATE INDEX IF NOT EXISTS user_feedback_status_created_at_idx\s+ON user_feedback \(status, created_at DESC\)/
    );
  });
});

describe("POST /api/feedback", { concurrency: 1 }, () => {
  it("rejects missing, out-of-range, and non-numeric ratings before writing", async () => {
    const cases = [
      {},
      { likely_to_use: 3, likely_to_share: 3 },
      { overall_rating: 3, likely_to_share: 3 },
      { overall_rating: 3, likely_to_use: 3 },
      { overall_rating: 0, likely_to_use: 1, likely_to_share: 1 },
      { overall_rating: 6, likely_to_use: 1, likely_to_share: 1 },
      { overall_rating: 1.5, likely_to_use: 1, likely_to_share: 1 },
      { overall_rating: "5", likely_to_use: 1, likely_to_share: 1 },
      { overall_rating: 1, likely_to_use: true, likely_to_share: 1 },
      null,
      [],
    ];
    for (const body of cases) {
      let queried = false;
      pool.query = async () => {
        queried = true;
        return { rows: [] };
      };
      const res = mockRes();
      await createFeedback({ auth: memberAuth(), body }, res);
      assert.equal(res.statusCode, 400, JSON.stringify(body));
      assert.equal(res.body.error, "Ratings must be whole numbers from 1 to 5");
      assert.equal(queried, false, JSON.stringify(body));
    }
  });

  it("rejects comments over 5000 characters and non-text comments before writing", async () => {
    const cases = [
      { ...validBody(), comments: "x".repeat(5001) },
      { ...validBody(), comments: 12 },
      { ...validBody(), comments: { text: "nope" } },
    ];
    for (const body of cases) {
      let queried = false;
      pool.query = async () => {
        queried = true;
        return { rows: [] };
      };
      const res = mockRes();
      await createFeedback({ auth: memberAuth(), body }, res);
      assert.equal(res.statusCode, 400, typeof body.comments);
      assert.equal(queried, false);
    }
    const long = mockRes();
    await createFeedback(
      { auth: memberAuth(), body: { ...validBody(), comments: "x".repeat(5001) } },
      long
    );
    assert.equal(long.body.error, "Comments must be 5000 characters or fewer");
    const typed = mockRes();
    await createFeedback(
      { auth: memberAuth(), body: { ...validBody(), comments: 12 } },
      typed
    );
    assert.equal(typed.body.error, "Comments must be text");
  });

  it("stores a 5000 character comment and blank comments as null", async () => {
    const longComment = "x".repeat(5000);
    const queries = install((sql, params) => {
      if (sql.includes("AS company_name")) return { rows: [submitterRow()] };
      if (sql.includes("COUNT(*)::int AS n")) return { rows: [{ n: 4, oldest: null }] };
      if (sql.includes("INSERT INTO user_feedback")) return { rows: [feedbackRow({ comments: params[8] })] };
      if (sql.includes("INSERT INTO admin_activity")) return { rows: [] };
      throw new Error(sql);
    });

    const saved = mockRes();
    await createFeedback(
      { auth: memberAuth(), body: { ...validBody(), comments: `  ${longComment}  ` } },
      saved
    );
    assert.equal(saved.statusCode, 201);
    assert.equal(saved.body.feedback.comments, longComment);
    assert.equal(queries.find((query) => query.sql.includes("INSERT INTO user_feedback")).params[8], longComment);

    const blank = mockRes();
    await createFeedback(
      { auth: memberAuth(), body: { overall_rating: 1, likely_to_use: 1, likely_to_share: 5, comments: "   " } },
      blank
    );
    assert.equal(blank.statusCode, 201);
    const inserts = queries.filter((query) => query.sql.includes("INSERT INTO user_feedback"));
    assert.equal(inserts[1].params[5], 1);
    assert.equal(inserts[1].params[6], 1);
    assert.equal(inserts[1].params[7], 5);
    assert.equal(inserts[1].params[8], null);
    assert.equal(blank.body.feedback.comments, null);
  });

  it("refuses a sixth submission in the same hour", async () => {
    const oldest = new Date(Date.now() - 30 * 60 * 1000);
    let inserted = false;
    pool.query = async (sql) => {
      const text = String(sql);
      if (text.includes("AS company_name")) return { rows: [submitterRow()] };
      if (text.includes("COUNT(*)::int AS n")) return { rows: [{ n: 5, oldest }] };
      if (text.includes("INSERT INTO user_feedback")) inserted = true;
      throw new Error(text);
    };
    const res = mockRes();
    await createFeedback({ auth: memberAuth(), body: validBody() }, res);
    assert.equal(res.statusCode, 429);
    assert.match(res.body.error, /Too many feedback submissions/);
    const retryAfter = Number(res.headers["Retry-After"]);
    assert.ok(retryAfter >= 29 * 60 && retryAfter <= 31 * 60);
    assert.equal(inserted, false);
  });

  it("does not write when the signed-in user no longer exists", async () => {
    let inserted = false;
    pool.query = async (sql) => {
      if (String(sql).includes("INSERT INTO user_feedback")) inserted = true;
      return { rows: [] };
    };
    const res = mockRes();
    await createFeedback({ auth: memberAuth(), body: validBody() }, res);
    assert.equal(res.statusCode, 401);
    assert.equal(res.body.error, "Invalid or expired session");
    assert.equal(inserted, false);
  });

  it("reports missing storage instead of a server error", async () => {
    const original = console.error;
    console.error = () => {};
    try {
      pool.query = async (sql) => {
        if (String(sql).includes("AS company_name")) return { rows: [submitterRow()] };
        const err = new Error('relation "user_feedback" does not exist');
        err.code = "42P01";
        throw err;
      };
      const res = mockRes();
      await createFeedback({ auth: memberAuth(), body: validBody() }, res);
      assert.equal(res.statusCode, 503);
      assert.equal(res.body.error, "Feedback storage is not set up yet");
    } finally {
      console.error = original;
    }
  });
});

describe("admin feedback review", { concurrency: 1 }, () => {
  it("defaults to new and reviewed, newest first, with counts for every status", async () => {
    const queries = install((sql) => {
      if (sql.includes("FILTER")) return { rows: [{ new: 2, reviewed: 1, archived: 4 }] };
      return {
        rows: [
          feedbackRow({ id: "15", overall_rating: "5" }),
          feedbackRow({ id: 9, status: "reviewed" }),
        ],
      };
    });
    const res = mockRes();
    await listAdminFeedback({ query: {} }, res);
    assert.equal(res.statusCode, 200);
    const list = queries.find((query) => query.sql.includes("ORDER BY"));
    assert.deepEqual(list.params[0], ["new", "reviewed"]);
    assert.match(list.sql, /ORDER BY created_at DESC, id DESC/);
    assert.equal(res.body.feedback[0].id, 15);
    assert.equal(res.body.feedback[0].overall_rating, 5);
    assert.equal(res.body.feedback[1].status, "reviewed");
    assert.deepEqual(res.body.counts, { new: 2, reviewed: 1, archived: 4 });
  });

  it("filters one status, lists everything for all, and rejects an unknown status", async () => {
    const archived = install((sql) => {
      if (sql.includes("FILTER")) return { rows: [{ new: 0, reviewed: 0, archived: 1 }] };
      return { rows: [feedbackRow({ status: "archived" })] };
    });
    const one = mockRes();
    await listAdminFeedback({ query: { status: "archived" } }, one);
    assert.equal(one.statusCode, 200);
    assert.deepEqual(archived.find((query) => query.sql.includes("ORDER BY")).params[0], ["archived"]);
    assert.equal(one.body.feedback[0].status, "archived");

    const all = install((sql) => {
      if (sql.includes("FILTER")) return { rows: [{ new: 1, reviewed: 1, archived: 1 }] };
      return { rows: [] };
    });
    const everything = mockRes();
    await listAdminFeedback({ query: { status: "all" } }, everything);
    assert.deepEqual(all.find((query) => query.sql.includes("ORDER BY")).params[0], [
      "new",
      "reviewed",
      "archived",
    ]);

    let queried = false;
    pool.query = async () => {
      queried = true;
      return { rows: [] };
    };
    const bad = mockRes();
    await listAdminFeedback({ query: { status: "deleted" } }, bad);
    assert.equal(bad.statusCode, 400);
    assert.equal(bad.body.error, "Status must be new, reviewed, archived, or all");
    assert.equal(queried, false);
  });

  it("sets and clears reviewed_at and archived_at from the new status", async () => {
    const queries = install((sql, params) => ({
      rows: [
        feedbackRow({
          id: params[0],
          status: params[1],
          reviewed_at: params[1] === "new" ? null : "2026-12-08T13:00:00.000Z",
          archived_at: params[1] === "archived" ? "2026-12-08T14:00:00.000Z" : null,
        }),
      ],
    }));

    const reviewed = mockRes();
    await updateAdminFeedbackStatus(
      { params: { id: "15" }, body: { status: "reviewed", reviewed_at: "2000-01-01" } },
      reviewed
    );
    assert.equal(reviewed.statusCode, 200);
    assert.equal(reviewed.body.feedback.status, "reviewed");
    assert.equal(reviewed.body.feedback.reviewed_at, "2026-12-08T13:00:00.000Z");
    assert.equal(queries[0].params.length, 2);
    assert.deepEqual(queries[0].params, [15, "reviewed"]);
    assert.match(queries[0].sql, /WHEN \$2 = 'reviewed' THEN CURRENT_TIMESTAMP/);
    assert.match(queries[0].sql, /WHEN \$2 = 'new' THEN NULL/);
    assert.match(queries[0].sql, /ELSE reviewed_at/);
    assert.match(queries[0].sql, /WHEN \$2 = 'archived' THEN CURRENT_TIMESTAMP/);
    assert.match(queries[0].sql, /WHEN \$2 = 'new' OR \$2 = 'reviewed' THEN NULL/);

    const archived = mockRes();
    await updateAdminFeedbackStatus({ params: { id: "15" }, body: { status: "archived" } }, archived);
    assert.deepEqual(queries[1].params, [15, "archived"]);
    assert.equal(archived.body.feedback.archived_at, "2026-12-08T14:00:00.000Z");

    const reopened = mockRes();
    await updateAdminFeedbackStatus({ params: { id: "15" }, body: { status: "new" } }, reopened);
    assert.deepEqual(queries[2].params, [15, "new"]);
    assert.equal(reopened.body.feedback.reviewed_at, null);
    assert.equal(reopened.body.feedback.archived_at, null);
  });

  it("returns 404 when the survey is missing or the id is not a row id", async () => {
    pool.query = async () => ({ rows: [] });
    const missing = mockRes();
    await updateAdminFeedbackStatus({ params: { id: "15" }, body: { status: "reviewed" } }, missing);
    assert.equal(missing.statusCode, 404);
    assert.equal(missing.body.error, "Feedback not found");

    let queried = false;
    pool.query = async () => {
      queried = true;
      return { rows: [] };
    };
    const badId = mockRes();
    await updateAdminFeedbackStatus({ params: { id: "nope" }, body: { status: "new" } }, badId);
    assert.equal(badId.statusCode, 404);
    assert.equal(queried, false);
  });

  it("rejects a status outside new, reviewed, and archived before writing", async () => {
    let queried = false;
    pool.query = async () => {
      queried = true;
      return { rows: [] };
    };
    const res = mockRes();
    await updateAdminFeedbackStatus({ params: { id: "15" }, body: { status: "deleted" } }, res);
    assert.equal(res.statusCode, 400);
    assert.equal(res.body.error, "Status must be new, reviewed, or archived");
    assert.equal(queried, false);
  });
});

describe("feedback routes", { concurrency: 1 }, () => {
  it("returns 401 when no bearer token is sent", async () => {
    const queries = install(() => {
      throw new Error("unauthenticated request should not touch the database");
    });
    for (const [method, path, body] of [
      ["POST", "/api/feedback", validBody()],
      ["GET", "/api/admin/feedback", undefined],
      ["PATCH", "/api/admin/feedback/15", { status: "reviewed" }],
    ]) {
      const res = await send(method, path, { body });
      assert.equal(res.status, 401, `${method} ${path}`);
      assert.equal(res.json.error, "Authentication required");
    }
    assert.equal(queries.length, 0);
  });

  it("returns 403 when a signed-in user opens the admin routes", async () => {
    const queries = install((sql, params) => {
      if (sql.includes("token_version")) {
        const row = sessionFor(params[0]);
        return { rows: row ? [row] : [] };
      }
      throw new Error(sql);
    });
    const token = signAuthToken({ userId: 8, tokenVersion: 1 });
    const list = await send("GET", "/api/admin/feedback", { token });
    assert.equal(list.status, 403);
    assert.equal(list.json.error, "Platform admin required");
    const patch = await send("PATCH", "/api/admin/feedback/15", {
      token,
      body: { status: "reviewed" },
    });
    assert.equal(patch.status, 403);
    assert.equal(patch.json.error, "Platform admin required");
    assert.equal(queries.some((query) => query.sql.includes("user_feedback")), false);
  });

  it("fills company and user fields from the session and logs the submit", async () => {
    const queries = install((sql, params) => {
      if (sql.includes("token_version")) {
        const row = sessionFor(params[0]);
        return { rows: row ? [row] : [] };
      }
      if (sql.includes("AS company_name")) {
        assert.deepEqual(params, [8, 4]);
        return { rows: [submitterRow()] };
      }
      if (sql.includes("COUNT(*)::int AS n")) {
        assert.equal(params[0], 8);
        return { rows: [{ n: 0, oldest: null }] };
      }
      if (sql.includes("INSERT INTO user_feedback")) {
        return {
          rows: [
            feedbackRow({
              client_id: params[0],
              user_id: params[1],
              company_name: params[2],
              user_name: params[3],
              user_email: params[4],
              overall_rating: params[5],
              likely_to_use: params[6],
              likely_to_share: params[7],
              comments: params[8],
              status: "new",
              created_at: "2026-12-08T12:00:00.000Z",
            }),
          ],
        };
      }
      if (sql.includes("INSERT INTO admin_activity")) return { rows: [] };
      throw new Error(sql);
    });

    const token = signAuthToken({ userId: 8, tokenVersion: 1 });
    const res = await send("POST", "/api/feedback", {
      token,
      body: {
        overall_rating: 5,
        likely_to_use: 4,
        likely_to_share: 3,
        comments: "  Please add batch notes  ",
        client_id: 999,
        user_id: 42,
        company_name: "Spoofed Co",
        user_name: "Mallory",
        user_email: "mallory@evil.test",
        status: "archived",
        created_at: "2000-01-01T00:00:00.000Z",
      },
    });

    assert.equal(res.status, 201);
    assert.equal(res.json.feedback.client_id, 4);
    assert.equal(res.json.feedback.user_id, 8);
    assert.equal(res.json.feedback.company_name, "Soap Co");
    assert.equal(res.json.feedback.user_name, "Ada Lovelace");
    assert.equal(res.json.feedback.user_email, "ada@soap.test");
    assert.equal(res.json.feedback.comments, "Please add batch notes");
    assert.equal(res.json.feedback.status, "new");
    assert.equal(res.json.feedback.created_at, "2026-12-08T12:00:00.000Z");

    const insert = queries.find((query) => query.sql.includes("INSERT INTO user_feedback"));
    assert.deepEqual(insert.params, [
      4,
      8,
      "Soap Co",
      "Ada Lovelace",
      "ada@soap.test",
      5,
      4,
      3,
      "Please add batch notes",
    ]);
    assert.equal(JSON.stringify(insert.params).includes("Spoofed"), false);
    assert.equal(JSON.stringify(insert.params).includes("Mallory"), false);
    assert.equal(JSON.stringify(insert.params).includes("archived"), false);

    const activity = queries.find((query) => query.sql.includes("INSERT INTO admin_activity"));
    assert.equal(activity.params[0], "feedback");
    assert.equal(activity.params[1], 4);
    assert.equal(activity.params[2], 8);
    assert.equal(activity.params[3], "ada@soap.test");
    assert.equal(activity.params[4], "Submitted feedback");
    const detail = JSON.parse(activity.params[5]);
    assert.equal(detail.action, "feedback_submitted");
    assert.equal(detail.feedbackId, 15);
    assert.equal(detail.overall_rating, 5);
    assert.equal(JSON.stringify(activity.params).includes("Please add batch notes"), false);
    assert.equal(JSON.stringify(activity.params).includes("Spoofed"), false);
  });

  it("lets a platform admin list and file surveys", async () => {
    const token = signAuthToken({ userId: 1, tokenVersion: 1 });
    install((sql, params) => {
      if (sql.includes("token_version")) {
        const row = sessionFor(params[0]);
        return { rows: row ? [row] : [] };
      }
      if (sql.includes("FILTER")) return { rows: [{ new: 1, reviewed: 0, archived: 0 }] };
      if (sql.includes("UPDATE user_feedback")) {
        return {
          rows: [feedbackRow({ id: params[0], status: params[1], archived_at: "2026-12-08T14:00:00.000Z" })],
        };
      }
      if (sql.includes("FROM user_feedback")) return { rows: [feedbackRow()] };
      if (sql.includes("INSERT INTO admin_activity")) return { rows: [] };
      throw new Error(sql);
    });

    const list = await send("GET", "/api/admin/feedback", { token });
    assert.equal(list.status, 200);
    assert.equal(list.json.feedback[0].company_name, "Soap Co");
    assert.deepEqual(list.json.counts, { new: 1, reviewed: 0, archived: 0 });

    const patch = await send("PATCH", "/api/admin/feedback/15", {
      token,
      body: { status: "archived" },
    });
    assert.equal(patch.status, 200);
    assert.equal(patch.json.feedback.id, 15);
    assert.equal(patch.json.feedback.status, "archived");
  });
});
