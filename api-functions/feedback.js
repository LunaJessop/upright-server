import { pool } from "../lib/db.js";
import { recordActivity } from "../lib/activityLog.js";

/**
 * Signed-in users submit a short survey. The company, person, and time come
 * from the session, not the body. Platform admins list and file the rows.
 *
 * At most 5 submissions per user in the past hour. auth_rate_limits cannot
 * count this: its action check only allows login, register, forgot_password,
 * and reset_password. The cap is a count of this table, so it holds on every
 * serverless instance.
 */

export const FEEDBACK_COMMENT_MAX = 5000;
export const FEEDBACK_PER_HOUR = 5;

const HOUR_MS = 60 * 60 * 1000;
const STATUSES = new Set(["new", "reviewed", "archived"]);
const OPEN_STATUSES = ["new", "reviewed"];
const ALL_STATUSES = ["new", "reviewed", "archived"];

const FEEDBACK_COLUMNS = `
  id, client_id, user_id, company_name, user_name, user_email,
  overall_rating, likely_to_use, likely_to_share, comments,
  status, reviewed_at, archived_at, created_at
`;

const SUBMITTER_SQL = `
  SELECT u.name AS user_name, u.email AS user_email, c.name AS company_name
  FROM users u
  JOIN clients c ON c.id = u.client_id
  WHERE u.id = $1 AND u.client_id = $2
`;

const RATE_SQL = `
  SELECT COUNT(*)::int AS n, MIN(created_at) AS oldest
  FROM user_feedback
  WHERE user_id = $1
    AND created_at > CURRENT_TIMESTAMP - INTERVAL '1 hour'
`;

const INSERT_SQL = `
  INSERT INTO user_feedback (
    client_id, user_id, company_name, user_name, user_email,
    overall_rating, likely_to_use, likely_to_share, comments
  ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
  RETURNING ${FEEDBACK_COLUMNS}
`;

const LIST_SQL = `
  SELECT ${FEEDBACK_COLUMNS}
  FROM user_feedback
  WHERE status = ANY($1::text[])
  ORDER BY created_at DESC, id DESC
`;

const COUNTS_SQL = `
  SELECT
    COUNT(*) FILTER (WHERE status = 'new')::int AS "new",
    COUNT(*) FILTER (WHERE status = 'reviewed')::int AS reviewed,
    COUNT(*) FILTER (WHERE status = 'archived')::int AS archived
  FROM user_feedback
`;

const UPDATE_SQL = `
  UPDATE user_feedback
  SET status = $2,
      reviewed_at = CASE
        WHEN $2 = 'reviewed' THEN CURRENT_TIMESTAMP
        WHEN $2 = 'new' THEN NULL
        ELSE reviewed_at
      END,
      archived_at = CASE
        WHEN $2 = 'archived' THEN CURRENT_TIMESTAMP
        WHEN $2 = 'new' OR $2 = 'reviewed' THEN NULL
        ELSE archived_at
      END
  WHERE id = $1
  RETURNING ${FEEDBACK_COLUMNS}
`;

function rating(value) {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 5) {
    return null;
  }
  return value;
}

export function parseFeedbackBody(body) {
  if (body == null || typeof body !== "object" || Array.isArray(body)) {
    return { error: "Ratings must be whole numbers from 1 to 5" };
  }
  const overall = rating(body.overall_rating);
  const use = rating(body.likely_to_use);
  const share = rating(body.likely_to_share);
  if (overall == null || use == null || share == null) {
    return { error: "Ratings must be whole numbers from 1 to 5" };
  }
  const comments = parseComments(body.comments);
  if (comments.error) return comments;
  return {
    value: {
      overall_rating: overall,
      likely_to_use: use,
      likely_to_share: share,
      comments: comments.comments,
    },
  };
}

function parseComments(value) {
  if (value == null) return { comments: null };
  if (typeof value !== "string") return { error: "Comments must be text" };
  const comments = value.trim();
  if (!comments) return { comments: null };
  if (comments.length > FEEDBACK_COMMENT_MAX) {
    return { error: "Comments must be 5000 characters or fewer" };
  }
  return { comments };
}

export function parseFeedbackListQuery(query = {}) {
  const raw = query?.status;
  if (raw == null || String(raw).trim() === "") {
    return { statuses: OPEN_STATUSES };
  }
  const status = String(raw).trim().toLowerCase();
  if (status === "all") return { statuses: ALL_STATUSES };
  if (STATUSES.has(status)) return { statuses: [status] };
  return { error: "Status must be new, reviewed, archived, or all" };
}

export function parseStatusUpdate(body) {
  if (body == null || typeof body !== "object" || Array.isArray(body)) {
    return { error: "Status must be new, reviewed, or archived" };
  }
  if (!STATUSES.has(body.status)) {
    return { error: "Status must be new, reviewed, or archived" };
  }
  return { status: body.status };
}

function authIds(req) {
  const userId = Number(req.auth?.userId);
  const clientId = Number(req.auth?.clientId);
  if (!Number.isInteger(userId) || userId <= 0 || !Number.isInteger(clientId) || clientId <= 0) {
    return null;
  }
  return { userId, clientId };
}

function feedbackId(value) {
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0 || id > 2147483647) return null;
  return id;
}

function present(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    client_id: Number(row.client_id),
    user_id: row.user_id == null ? null : Number(row.user_id),
    company_name: row.company_name,
    user_name: row.user_name,
    user_email: row.user_email,
    overall_rating: Number(row.overall_rating),
    likely_to_use: Number(row.likely_to_use),
    likely_to_share: Number(row.likely_to_share),
    comments: row.comments ?? null,
    status: row.status,
    reviewed_at: row.reviewed_at ?? null,
    archived_at: row.archived_at ?? null,
    created_at: row.created_at,
  };
}

function presentCounts(row) {
  return {
    new: Number(row?.new ?? 0),
    reviewed: Number(row?.reviewed ?? 0),
    archived: Number(row?.archived ?? 0),
  };
}

function missingFeedbackTable(err) {
  return err?.code === "42P01" && /user_feedback/i.test(String(err?.message ?? ""));
}

function retryAfterSeconds(oldest) {
  const oldestMs = oldest instanceof Date ? oldest.getTime() : new Date(oldest ?? "").getTime();
  if (!Number.isFinite(oldestMs)) return Math.ceil(HOUR_MS / 1000);
  const remaining = oldestMs + HOUR_MS - Date.now();
  return Math.max(1, Math.ceil(remaining / 1000));
}

function rateLimitMessage(seconds) {
  const minutes = Math.max(1, Math.ceil(Number(seconds) / 60));
  const unit = minutes === 1 ? "minute" : "minutes";
  return `Too many feedback submissions. Please try again in ${minutes} ${unit}.`;
}

function snapshot(row) {
  return {
    company_name: String(row?.company_name ?? "").trim(),
    user_name: String(row?.user_name ?? "").trim(),
    user_email: String(row?.user_email ?? "").trim(),
  };
}

export async function createFeedback(req, res) {
  const ids = authIds(req);
  if (!ids) return res.status(401).json({ error: "Authentication required" });

  const parsed = parseFeedbackBody(req.body);
  if (parsed.error) return res.status(400).json({ error: parsed.error });

  try {
    const profileResult = await pool.query(SUBMITTER_SQL, [ids.userId, ids.clientId]);
    const profile = snapshot(profileResult.rows[0]);
    if (!profileResult.rows[0]) {
      return res.status(401).json({ error: "Invalid or expired session" });
    }

    const rate = await pool.query(RATE_SQL, [ids.userId]);
    const recent = Number(rate.rows[0]?.n ?? 0);
    if (recent >= FEEDBACK_PER_HOUR) {
      const seconds = retryAfterSeconds(rate.rows[0]?.oldest);
      res.setHeader("Retry-After", String(seconds));
      return res.status(429).json({ error: rateLimitMessage(seconds) });
    }

    const { rows } = await pool.query(INSERT_SQL, [
      ids.clientId,
      ids.userId,
      profile.company_name,
      profile.user_name,
      profile.user_email,
      parsed.value.overall_rating,
      parsed.value.likely_to_use,
      parsed.value.likely_to_share,
      parsed.value.comments,
    ]);
    const feedback = present(rows[0]);
    if (!feedback) return res.status(500).json({ error: "Failed to save feedback" });

    await recordActivity({
      type: "feedback",
      clientId: ids.clientId,
      userId: ids.userId,
      email: profile.user_email,
      message: "Submitted feedback",
      detail: {
        action: "feedback_submitted",
        feedbackId: feedback.id,
        overall_rating: feedback.overall_rating,
        likely_to_use: feedback.likely_to_use,
        likely_to_share: feedback.likely_to_share,
      },
    });

    return res.status(201).json({ feedback });
  } catch (err) {
    console.error(err);
    if (missingFeedbackTable(err)) {
      return res.status(503).json({ error: "Feedback storage is not set up yet" });
    }
    if (err?.code === "23503") {
      return res.status(401).json({ error: "Invalid or expired session" });
    }
    if (err?.code === "23514") {
      if (String(err.constraint ?? "").includes("comments")) {
        return res.status(400).json({ error: "Comments must be 5000 characters or fewer" });
      }
      return res.status(400).json({ error: "Ratings must be whole numbers from 1 to 5" });
    }
    return res.status(500).json({ error: "Failed to save feedback" });
  }
}

export async function listAdminFeedback(req, res) {
  const parsed = parseFeedbackListQuery(req.query);
  if (parsed.error) return res.status(400).json({ error: parsed.error });

  try {
    const [listResult, countResult] = await Promise.all([
      pool.query(LIST_SQL, [parsed.statuses]),
      pool.query(COUNTS_SQL),
    ]);
    return res.json({
      feedback: listResult.rows.map(present),
      counts: presentCounts(countResult.rows[0]),
    });
  } catch (err) {
    console.error(err);
    if (missingFeedbackTable(err)) {
      return res.status(503).json({ error: "Feedback storage is not set up yet" });
    }
    return res.status(500).json({ error: "Failed to load feedback" });
  }
}

export async function updateAdminFeedbackStatus(req, res) {
  const parsed = parseStatusUpdate(req.body);
  if (parsed.error) return res.status(400).json({ error: parsed.error });

  const id = feedbackId(req.params?.id);
  if (!id) return res.status(404).json({ error: "Feedback not found" });

  try {
    const { rows } = await pool.query(UPDATE_SQL, [id, parsed.status]);
    const feedback = present(rows[0]);
    if (!feedback) return res.status(404).json({ error: "Feedback not found" });
    return res.json({ feedback });
  } catch (err) {
    console.error(err);
    if (missingFeedbackTable(err)) {
      return res.status(503).json({ error: "Feedback storage is not set up yet" });
    }
    return res.status(500).json({ error: "Failed to update feedback" });
  }
}
