-- A person's territory within their region (e.g. the states an account executive covers), set by an admin in People &
-- routing or by "Import reporting lines". Additive only: a new nullable column; existing rows keep working with NULL.
ALTER TABLE users ADD COLUMN territory TEXT;
