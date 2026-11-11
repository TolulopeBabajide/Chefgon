'use strict';
const B = require('../booking.js');
const { ApiError } = require('./errors.cjs');
function exact(value, keys) {
  return value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === keys.length && keys.every(k => Object.hasOwn(value, k));
}
function proposal(input, request, now) {
  if (!exact(input, ['expectedVersion', 'spec', 'items', 'currency', 'expiresAt', 'allergyNote']) || !Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 0) throw new ApiError(400, 'Provide a complete quote and its expectedVersion.');
  const keys = ['dishes', 'ingredients', 'exclusions', 'allergies', 'quantity', 'notes'];
  if (!exact(input.spec, keys) || keys.some(k => typeof input.spec[k] !== 'string')) throw new ApiError(422, 'Provide the complete proposed meal specification.');
  const spec = Object.fromEntries(keys.map(k => [k, input.spec[k].trim()]));
  if (spec.allergies !== (request.details.allergies || '')) throw new ApiError(422, 'Customer allergy disclosures cannot be changed by a chef.');
  const checked = B.validate({ ...request.details, ...spec }, new Date(now));
  if (!checked.ok) throw new ApiError(422, 'Check the proposed meal specification.', checked.errors);
  if (typeof input.allergyNote !== 'string' || !input.allergyNote.trim() || input.allergyNote.length > 2000) throw new ApiError(422, 'Explain allergy handling and any limitations before the customer approves.');
  if (input.currency !== 'NGN' || input.currency !== request.details.currency) throw new ApiError(422, 'The quote currency must match the NGN request.');
  if (!Array.isArray(input.items) || input.items.length < 1 || input.items.length > 20) throw new ApiError(422, 'Provide 1–20 itemised charges, including delivery or fees where applicable.');
  const items = input.items.map(item => {
    if (!exact(item, ['label', 'amountMinor']) || typeof item.label !== 'string' || !item.label.trim() || item.label.length > 100 || !Number.isSafeInteger(item.amountMinor) || item.amountMinor < 1 || item.amountMinor > 10000000000) throw new ApiError(422, 'Each charge needs a label and a positive integer amount in kobo.');
    return { label: item.label.trim(), amountMinor: item.amountMinor };
  });
  const totalMinor = items.reduce((sum, item) => sum + item.amountMinor, 0);
  if (totalMinor > 10000000000) throw new ApiError(422, 'Quote total exceeds the pilot limit.');
  const expiresAt = typeof input.expiresAt === 'string' ? Date.parse(input.expiresAt) : NaN;
  if (!Number.isFinite(expiresAt) || new Date(expiresAt).toISOString() !== input.expiresAt || expiresAt <= now || expiresAt > now + 7 * 86400000 || expiresAt > B.requestedTime(request.details.date, request.details.time)) throw new ApiError(422, 'Quote expiry must be a future ISO timestamp within seven days and before the requested meal time.');
  return { spec, items, totalMinor, currency: input.currency, expiresAt, allergyNote: input.allergyNote.trim() };
}
module.exports = { proposal, exact };
