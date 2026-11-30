-- SMART PROJECTS — 005 Display labels (Arabic, English) for the curtains & furnishings option values.
-- Stored at the schema root as "x-option-labels"; the custom-field validator ignores root keys.
BEGIN;
SET search_path = sp, public;

CREATE TEMP TABLE curtain_labels ON COMMIT DROP AS SELECT '{
  "curtains": ["ستائر", "Curtains"], "blackout": ["بلاك آوت", "Blackout"], "sheer": ["شيفون", "Sheer"],
  "roller_blind": ["ستائر رول", "Roller blind"], "roman_blind": ["ستائر روماني", "Roman blind"],
  "wooden_blind": ["ستائر خشبية", "Wooden blind"], "vertical_blind": ["ستائر عمودية", "Vertical blind"],
  "motorized": ["محركات كهربائية", "Motorised"], "upholstery": ["تنجيد", "Upholstery"], "carpet": ["سجاد", "Carpet"],
  "wall_to_wall_carpet": ["موكيت", "Wall-to-wall carpet"], "bedding": ["مفارش", "Bedding"], "cushions": ["خداديات", "Cushions"],
  "villa": ["فيلا", "Villa"], "apartment": ["شقة", "Apartment"], "palace": ["قصر", "Palace"], "office": ["مكتب", "Office"],
  "hotel": ["فندق", "Hotel"], "hospital": ["مستشفى", "Hospital"], "school": ["مدرسة", "School"], "mosque": ["مسجد", "Mosque"],
  "other": ["أخرى", "Other"], "ceiling": ["سقف", "Ceiling"], "wall": ["جدار", "Wall"], "recess": ["داخل الفتحة", "Recess"],
  "mixed": ["مختلط", "Mixed"], "none": ["بدون", "None"], "standard": ["عادية", "Standard"], "thermal": ["حرارية", "Thermal"]
}'::jsonb AS labels;

UPDATE sp.sector_templates SET custom_fields_schema = custom_fields_schema || jsonb_build_object('x-option-labels', (SELECT labels FROM curtain_labels))
 WHERE key = 'curtains_furnishings';

-- Copies already enabled by tenants (RLS: one tenant at a time).
DO $$
DECLARE t uuid;
BEGIN
  FOR t IN SELECT id FROM sp.tenants LOOP
    PERFORM set_config('app.tenant_id', t::text, true);
    UPDATE sp.project_types SET custom_fields_schema = custom_fields_schema || jsonb_build_object('x-option-labels', (SELECT labels FROM curtain_labels))
     WHERE key = 'curtains_furnishings' AND NOT custom_fields_schema ? 'x-option-labels';
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END $$;

COMMIT;
