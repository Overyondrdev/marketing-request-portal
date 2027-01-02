-- The company org chart (owner, 1 Jan 2027: "Update the system with this and also update the Who's Who at Yondr
-- webpage"): each person's department and reporting level as the org chart gives them, and when the chart last set
-- them (People & routing → Import reporting lines, columns "Org department" and "Level"). Who's who shows this
-- department and the chart's title; request routing keeps its own departments (users.department). Additive, nullable.
ALTER TABLE users ADD COLUMN org_department TEXT;
ALTER TABLE users ADD COLUMN org_level INTEGER;
ALTER TABLE users ADD COLUMN org_at TEXT;
