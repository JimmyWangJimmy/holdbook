-- One account is dedicated to one trusted shadow stream. Height is an explicit anchor on first import.
CREATE TABLE block_journal (
    account_id uuid NOT NULL REFERENCES accounts,
    height bigint NOT NULL CHECK(height >= 0),
    block_hash text NOT NULL,
    parent_hash text NOT NULL,
    postings jsonb NOT NULL CHECK(jsonb_typeof(postings) = 'array'),
    PRIMARY KEY(account_id,height),
    UNIQUE(account_id,block_hash)
);
