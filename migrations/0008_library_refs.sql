-- Files referenced from the Asset Library instead of uploaded again ("We already have this in the Asset Library",
-- owner's decision, 10 Dec 2026). Additive only: new nullable columns; existing rows keep working with NULLs.
-- A library reference is a reference file with no copy in R2 (r2_key '', size 0): its asset id and link.

ALTER TABLE files ADD COLUMN library_asset_id TEXT;     -- the Asset Library asset id
ALTER TABLE files ADD COLUMN library_url TEXT;          -- its page in the library (/a/<id>/<slug>, or /a/<id>)
ALTER TABLE files ADD COLUMN library_restricted INTEGER; -- 1: the person who added it couldn't see it (stored by id only)
