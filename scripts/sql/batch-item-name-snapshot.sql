-- Keep past batches readable after an item is deleted.
-- Paste this whole script into the Neon SQL Editor. Safe to run more than once.
-- Apply this before deploying the matching API change.
--
-- What this does:
-- 1. Saves the item name on batches and batch_components.
-- 2. Lets those item_id columns become null when the item is deleted.
-- 3. Changes batches.item_id and batch_components.item_id so deleting an
--    item sets the link to null instead of blocking the delete.
--
-- Still blocked in the API: deleting an item used in another item's recipe,
-- or used in a planned / in-progress batch.
--
-- Other tables that reference items(id), from the setup scripts in this repo:
--   bom_items.parent_item_id / component_item_id — deleteItem already removes
--     those rows. Leave these foreign keys as they are.
--   item_skus.item_id — ON DELETE CASCADE
--   inventory, item_inventory_goals, item_routers, purchase_lots, item_tags,
--     inventory_transactions — ON DELETE CASCADE
--   batch_phases.source_item_id, item_router_phases.source_item_id —
--     ON DELETE SET NULL
-- After this script, batches.item_id and batch_components.item_id are the
-- remaining NO ACTION links besides bom_items, and they become SET NULL.

ALTER TABLE batches ADD COLUMN IF NOT EXISTS item_name TEXT;
ALTER TABLE batch_components ADD COLUMN IF NOT EXISTS item_name TEXT;

UPDATE batches b
SET item_name = i.name
FROM items i
WHERE b.item_id = i.id
  AND b.item_name IS NULL;

UPDATE batch_components bc
SET item_name = i.name
FROM items i
WHERE bc.item_id = i.id
  AND bc.item_name IS NULL;

ALTER TABLE batches ALTER COLUMN item_id DROP NOT NULL;
ALTER TABLE batch_components ALTER COLUMN item_id DROP NOT NULL;

DO $$
DECLARE
  rec record;
BEGIN
  FOR rec IN
    SELECT c.conname
    FROM pg_constraint c
    JOIN pg_class t ON t.oid = c.conrelid
    JOIN pg_namespace n ON n.oid = t.relnamespace
    JOIN pg_attribute a
      ON a.attrelid = t.oid
     AND a.attnum = ANY (c.conkey)
    WHERE n.nspname = 'public'
      AND t.relname = 'batches'
      AND c.contype = 'f'
      AND a.attname = 'item_id'
      AND c.confdeltype IS DISTINCT FROM 'n'
  LOOP
    EXECUTE format('ALTER TABLE batches DROP CONSTRAINT %I', rec.conname);
  END LOOP;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint c
    JOIN pg_class t ON t.oid = c.conrelid
    JOIN pg_namespace n ON n.oid = t.relnamespace
    JOIN pg_attribute a
      ON a.attrelid = t.oid
     AND a.attnum = ANY (c.conkey)
    WHERE n.nspname = 'public'
      AND t.relname = 'batches'
      AND c.contype = 'f'
      AND a.attname = 'item_id'
      AND c.confdeltype = 'n'
  ) THEN
    ALTER TABLE batches
      ADD CONSTRAINT batches_item_id_fkey
      FOREIGN KEY (item_id) REFERENCES items(id) ON DELETE SET NULL;
  END IF;
END $$;

DO $$
DECLARE
  rec record;
BEGIN
  FOR rec IN
    SELECT c.conname
    FROM pg_constraint c
    JOIN pg_class t ON t.oid = c.conrelid
    JOIN pg_namespace n ON n.oid = t.relnamespace
    JOIN pg_attribute a
      ON a.attrelid = t.oid
     AND a.attnum = ANY (c.conkey)
    WHERE n.nspname = 'public'
      AND t.relname = 'batch_components'
      AND c.contype = 'f'
      AND a.attname = 'item_id'
      AND c.confdeltype IS DISTINCT FROM 'n'
  LOOP
    EXECUTE format('ALTER TABLE batch_components DROP CONSTRAINT %I', rec.conname);
  END LOOP;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint c
    JOIN pg_class t ON t.oid = c.conrelid
    JOIN pg_namespace n ON n.oid = t.relnamespace
    JOIN pg_attribute a
      ON a.attrelid = t.oid
     AND a.attnum = ANY (c.conkey)
    WHERE n.nspname = 'public'
      AND t.relname = 'batch_components'
      AND c.contype = 'f'
      AND a.attname = 'item_id'
      AND c.confdeltype = 'n'
  ) THEN
    ALTER TABLE batch_components
      ADD CONSTRAINT batch_components_item_id_fkey
      FOREIGN KEY (item_id) REFERENCES items(id) ON DELETE SET NULL;
  END IF;
END $$;

-- Check: remaining foreign keys that point at items(id).
-- Expect batches.item_id and batch_components.item_id to show SET NULL ('n').
-- bom_items may still show NO ACTION ('a') or RESTRICT ('r'); deleteItem
-- already deletes those recipe rows before deleting the item.
SELECT
  conrelid::regclass AS table_name,
  conname,
  pg_get_constraintdef(oid) AS definition,
  confdeltype
FROM pg_constraint
WHERE confrelid = 'items'::regclass
  AND contype = 'f'
ORDER BY conrelid::regclass::text, conname;
