CREATE TABLE accounts (
    id uuid PRIMARY KEY,
    opening bigint NOT NULL CHECK (opening BETWEEN 1 AND 1000000000000),
    available bigint NOT NULL CHECK (available >= 0),
    reserved bigint NOT NULL DEFAULT 0 CHECK (reserved >= 0),
    settled bigint NOT NULL DEFAULT 0 CHECK (settled >= 0),
    CHECK (opening = available + reserved + settled)
);
CREATE TABLE holds (
    account_id uuid REFERENCES accounts,
    id uuid NOT NULL,
    amount bigint NOT NULL CHECK(amount > 0),
    remaining bigint NOT NULL CHECK(remaining BETWEEN 0 AND amount),
    PRIMARY KEY(account_id,id)
);
CREATE TABLE receipts (
    account_id uuid REFERENCES accounts,
    request_id uuid NOT NULL,
    action text NOT NULL CHECK(action IN ('HOLD','CAPTURE','RELEASE')),
    hold_id uuid NOT NULL,
    amount bigint NOT NULL CHECK(amount > 0),
    outcome text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY(account_id, request_id)
);
-- Each row moves one amount between two different buckets.
CREATE TABLE transfers (
    event_id uuid PRIMARY KEY,
    account_id uuid NOT NULL,
    request_id uuid NOT NULL,
    hold_id uuid NOT NULL,
    available_delta bigint NOT NULL,
    reserved_delta bigint NOT NULL,
    settled_delta bigint NOT NULL,
    CHECK (available_delta + reserved_delta + settled_delta = 0),
    CHECK ((available_delta<0 AND reserved_delta>0 AND settled_delta=0)
        OR (reserved_delta<0 AND available_delta>0 AND settled_delta=0)
        OR (reserved_delta<0 AND settled_delta>0 AND available_delta=0)),
    UNIQUE(account_id, request_id),
    FOREIGN KEY(account_id, request_id) REFERENCES receipts,
    FOREIGN KEY(account_id, hold_id) REFERENCES holds
);
CREATE TABLE outbox (
    event_id uuid PRIMARY KEY REFERENCES transfers,
    created_at timestamptz NOT NULL DEFAULT now(),
    delivered_at timestamptz
);
CREATE INDEX pending ON outbox(created_at,event_id) WHERE delivered_at IS NULL;
CREATE TABLE inbox (event_id uuid PRIMARY KEY REFERENCES transfers);
CREATE TABLE projection (
    account_id uuid PRIMARY KEY REFERENCES accounts,
    reserved bigint NOT NULL, settled bigint NOT NULL
);
