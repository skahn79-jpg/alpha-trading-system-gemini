CREATE TABLE IF NOT EXISTS prediction_store (
  singleton boolean PRIMARY KEY CHECK (singleton),
  revision bigint NOT NULL DEFAULT 0 CHECK (revision >= 0),
  predictions jsonb NOT NULL CHECK (jsonb_typeof(predictions) = 'array'),
  model jsonb CHECK (jsonb_typeof(model) = 'object')
);
