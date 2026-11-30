import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ObjectSchema, validateCustomFields } from './custom-fields';

// Same shape as the curtains & furnishings template (migration 003).
const curtains: ObjectSchema = {
  type: 'object',
  properties: {
    product_lines: { type: 'array', items: { type: 'string', enum: ['curtains', 'blackout', 'sheer', 'motorized'] } },
    building_type: { type: 'string', enum: ['villa', 'apartment', 'office'] },
    rooms_count: { type: 'integer', minimum: 0 },
    default_fullness_ratio: { type: 'number', minimum: 1, maximum: 3.5 },
    motorization: { type: 'boolean' },
  },
};
const paths = (v: unknown) => validateCustomFields(curtains, v).map((i) => i.path);

test('accepts a valid curtains project', () => {
  assert.deepEqual(validateCustomFields(curtains, {
    product_lines: ['curtains', 'blackout'], building_type: 'villa', rooms_count: 6, default_fullness_ratio: 2.5, motorization: true,
  }), []);
  assert.deepEqual(validateCustomFields(curtains, {}), [], 'all fields optional');
  assert.deepEqual(validateCustomFields(curtains, { rooms_count: null }), [], 'null clears a field');
});

test('rejects wrong types, out-of-range numbers and unknown options', () => {
  assert.deepEqual(paths({ rooms_count: 2.5 }), ['customFields.rooms_count']);
  assert.deepEqual(paths({ rooms_count: '6' }), ['customFields.rooms_count']);
  assert.deepEqual(paths({ default_fullness_ratio: 4 }), ['customFields.default_fullness_ratio']);
  assert.deepEqual(paths({ default_fullness_ratio: 0.5 }), ['customFields.default_fullness_ratio']);
  assert.deepEqual(paths({ building_type: 'castle' }), ['customFields.building_type']);
  assert.deepEqual(paths({ motorization: 'yes' }), ['customFields.motorization']);
  assert.deepEqual(paths({ product_lines: ['curtains', 'carpet'] }), ['customFields.product_lines']);
  assert.deepEqual(paths({ product_lines: ['curtains', 'curtains'] }), ['customFields.product_lines']);
  assert.deepEqual(paths({ product_lines: 'curtains' }), ['customFields.product_lines']);
});

test('rejects unknown fields and non-object input; enforces required', () => {
  assert.deepEqual(paths({ colour: 'red' }), ['customFields.colour']);
  assert.deepEqual(paths([1]), ['customFields']);
  assert.deepEqual(paths(null), ['customFields']);
  const withRequired: ObjectSchema = { ...curtains, required: ['building_type'] };
  assert.deepEqual(validateCustomFields(withRequired, {}).map((i) => i.path), ['customFields.building_type']);
});
