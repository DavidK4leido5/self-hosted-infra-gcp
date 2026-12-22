CREATE TABLE links (
    code text PRIMARY KEY,
    target_url text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);