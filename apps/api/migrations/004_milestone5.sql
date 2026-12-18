-- Milestone 5: managed sign-in (WorkOS AuthKit). People still belong to companies through
-- memberships; an identity only says which outside account proves who a user is.

-- Accounts that sign in through a provider have no password here.
ALTER TABLE users ALTER COLUMN password_hash DROP NOT NULL;

CREATE TABLE user_identities (
  provider         text NOT NULL CHECK (provider IN ('workos')),
  subject          text NOT NULL CHECK (length(subject) BETWEEN 1 AND 200),   -- the provider's user id
  user_id          uuid NOT NULL REFERENCES users(id),
  email            citext NOT NULL,                                          -- verified email at last sign-in
  created_at       timestamptz NOT NULL DEFAULT now(),
  last_sign_in_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (provider, subject)
);
CREATE INDEX user_identities_user_idx ON user_identities(user_id);

-- The provider's session id, so signing out here also ends the provider session (shared phones).
ALTER TABLE sessions ADD COLUMN provider_session_id text;

GRANT SELECT, INSERT, UPDATE ON user_identities TO jobsite_app;
