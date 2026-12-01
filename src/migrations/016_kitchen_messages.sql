-- The kitchen answers the waiter: "+10 min", "we are out of X", "ask the guest".
-- Messages reach the register app as notifications; "out of" also feeds a
-- stop list the register shows until the kitchen clears it or the day ends.
CREATE TABLE IF NOT EXISTS kitchen_messages (
  id             bigserial PRIMARY KEY,
  account_id     integer NOT NULL REFERENCES accounts ON DELETE CASCADE,
  ticket_id      bigint REFERENCES tickets ON DELETE CASCADE,
  transaction_id bigint,                      -- transactions.id, for the register to name the check
  kind           text NOT NULL,               -- delay / out / ask
  minutes        integer,                     -- delay: how much longer
  product_id     integer,                     -- out: which product
  product_name   text,
  by_name        text,                        -- cook or screen that sent it
  device_id      integer REFERENCES devices ON DELETE SET NULL,
  spot_id        integer,
  at             timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS kitchen_messages_at ON kitchen_messages (account_id, at DESC);

CREATE TABLE IF NOT EXISTS stop_items (
  account_id        integer NOT NULL REFERENCES accounts ON DELETE CASCADE,
  poster_product_id integer NOT NULL,
  name              text NOT NULL,
  since             timestamptz NOT NULL DEFAULT now(),
  by_name           text,
  PRIMARY KEY (account_id, poster_product_id)
);
