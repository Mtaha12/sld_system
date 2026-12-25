/**
 * Normalizes a Law / Statute name for duplicate detection (e.g. "Federal Excise Act,2005" === "Federal Excise Act, 2005").
 * @param {string} name
 * @returns {string}
 */
export const normalizeLawKey = (name) => {
  if (!name) return '';
  return String(name)
    .toLowerCase()
    .replace(/\s*,\s*/g, ',')
    .replace(/\s+/g, ' ')
    .trim();
};

/**
 * Deduplicates law names/objects by normalized key, preferring the variant that has Case Law data
 * (and on ties, preferring standard comma-space formatting like "Act, 2005" over "Act,2005").
 *
 * @template T
 * @param {T[]} items
 * @param {Set<string>} caseLawLowerSet
 * @param {(item: T) => string} [getName]
 * @returns {T[]}
 */
export const deduplicateLawItems = (items, caseLawLowerSet, getName = (x) => x) => {
  if (!Array.isArray(items) || items.length === 0) return [];
  const byKey = new Map();

  for (const item of items) {
    const rawName = String(getName(item) || '').trim();
    if (!rawName) continue;
    const key = normalizeLawKey(rawName);
    if (!key) continue;

    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, item);
      continue;
    }

    const existingName = String(getName(existing) || '').trim();
    const existingHasCases = caseLawLowerSet?.has(existingName.toLowerCase()) || false;
    const candidateHasCases = caseLawLowerSet?.has(rawName.toLowerCase()) || false;

    if (candidateHasCases && !existingHasCases) {
      byKey.set(key, item);
    } else if (candidateHasCases === existingHasCases) {
      const existingHasTightComma = /,\S/.test(existingName);
      const candidateHasTightComma = /,\S/.test(rawName);
      if (existingHasTightComma && !candidateHasTightComma) {
        byKey.set(key, item);
      }
    }
  }

  return Array.from(byKey.values());
};
