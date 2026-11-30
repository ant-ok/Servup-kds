-- Classic KDS (no per-person accounting): each screen acts as one technical
-- employee, so portions still get a maker for reports without any PIN.
ALTER TABLE employees ADD COLUMN IF NOT EXISTS device_id integer REFERENCES devices ON DELETE SET NULL;
CREATE UNIQUE INDEX IF NOT EXISTS employees_device ON employees (account_id, device_id) WHERE device_id IS NOT NULL;
