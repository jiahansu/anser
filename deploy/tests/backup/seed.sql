SELECT setseed(0.42);
CREATE TABLE messages (id uuid PRIMARY KEY DEFAULT uuidv7(), body text, created_at timestamptz DEFAULT now());
CREATE TABLE deliveries (id bigserial PRIMARY KEY, message uuid, state text);
CREATE TABLE agents (id int PRIMARY KEY, name text, seen timestamptz);
CREATE TABLE empty_one (id int);
CREATE FUNCTION use_it(n int) RETURNS void LANGUAGE sql AS $$
  INSERT INTO messages (body) SELECT string_agg(md5(random()::text), E' \\ \n') FROM generate_series(1, n) g, generate_series(1, 6 + g % 5) GROUP BY g;
  INSERT INTO deliveries (message, state) SELECT id, 'acked' FROM messages ORDER BY id DESC LIMIT n * 2;
  UPDATE agents SET seen = now() WHERE random() < 0.5 $$;
INSERT INTO agents SELECT g, 'agent ' || g, now() FROM generate_series(1, 400) g;
SELECT use_it(60000);
