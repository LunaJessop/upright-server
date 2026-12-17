-- Feedback a signed-in user sends for the platform admin to review.
-- Company name, user name, and email are copied at submit time so a later
-- rename does not rewrite the survey.
-- Safe to run more than once. It does not change rows already stored.

CREATE TABLE IF NOT EXISTS user_feedback (
  id SERIAL PRIMARY KEY,
  client_id INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  company_name TEXT NOT NULL,
  user_name TEXT NOT NULL,
  user_email TEXT NOT NULL,
  overall_rating SMALLINT NOT NULL CHECK (overall_rating BETWEEN 1 AND 5),
  likely_to_use SMALLINT NOT NULL CHECK (likely_to_use BETWEEN 1 AND 5),
  likely_to_share SMALLINT NOT NULL CHECK (likely_to_share BETWEEN 1 AND 5),
  comments TEXT CHECK (comments IS NULL OR char_length(comments) <= 5000),
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'reviewed', 'archived')),
  reviewed_at TIMESTAMPTZ,
  archived_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS user_feedback_status_created_at_idx
  ON user_feedback (status, created_at DESC);
