import * as z from 'zod';

// Unknown properties from external label JSON files are intentionally stripped
// by z.object().
export const LabelSpecSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, { error: 'Label name must not be empty' })
    // GitHub's REST API reference does not document a maximum label name length,
    // but GitHub's label form HTML sets `data-maxlength="50"` on
    // `input[name="label[name]"]` and the API rejects longer names with 422.
    .max(50, {
      error: (iss) =>
        `Label name exceeds GitHub's 50-character limit (${String(iss.input).length} characters)`,
    }),
  color: z
    .string()
    .trim()
    .regex(/^#?(?:[0-9a-f]{3}|[0-9a-f]{6})$/i, {
      error: (iss) =>
        `Invalid hex color ${JSON.stringify(String(iss.input))}: expected 3 or 6 hex digits`,
    })
    .transform((val) => {
      const hex = val.replace(/^#/, '').toLowerCase();
      return hex.length === 3 ? [...hex].map((ch) => ch + ch).join('') : hex;
    }),
  description: z
    .string()
    // GitHub's REST API caps label descriptions at 100 characters:
    // https://docs.github.com/en/rest/issues/labels#create-a-label
    .max(100, {
      error: (iss) =>
        `Label description exceeds GitHub's 100-character limit (${String(iss.input).length} characters)`,
    })
    .nullish()
    .transform((val) => val ?? ''),
});

/**
 * Canonical specification for a repository label parsed from GitHub settings
 * or provided as JSON input.
 */
export type LabelSpec = z.output<typeof LabelSpecSchema>;

/**
 * Normalizes and validates a single label definition, rejecting empty names,
 * invalid hex colors, and values exceeding GitHub's length limits.
 */
export function normalizeLabelSpec(raw: unknown, context?: string): LabelSpec {
  const parsed = LabelSpecSchema.safeParse(raw);
  if (!parsed.success) {
    const detail = z.prettifyError(parsed.error);
    throw new Error(context ? `Invalid ${context}:\n${detail}` : detail);
  }
  return parsed.data;
}

/**
 * Inserts `spec` into `labelsByLowerName` keyed by lowercase name, ignoring
 * identical duplicates and throwing if a case-insensitive duplicate conflicts.
 */
export function addUniqueLabelSpec(
  labelsByLowerName: Map<string, LabelSpec>,
  spec: LabelSpec,
  sourceContext?: string,
): void {
  const key = spec.name.toLowerCase();
  const existing = labelsByLowerName.get(key);
  if (!existing) {
    labelsByLowerName.set(key, spec);
    return;
  }

  if (
    existing.name === spec.name &&
    existing.color === spec.color &&
    existing.description === spec.description
  ) {
    return;
  }

  const context = sourceContext ? ` while processing ${sourceContext}` : '';
  throw new Error(
    `Conflicting definitions for label ${JSON.stringify(spec.name)}${context}: ` +
      `existing=${JSON.stringify(existing)} vs new=${JSON.stringify(spec)}`,
  );
}

/**
 * Parses and normalizes an unknown JSON value into a deduplicated non-empty
 * list of `LabelSpec` entries.
 */
export function parseLabelSpecs(data: unknown): LabelSpec[] {
  if (!Array.isArray(data)) {
    throw new Error('Expected labels JSON to be an array of { name, color, description } objects');
  }
  if (data.length === 0) {
    throw new Error('Labels JSON array is empty; refusing to proceed with 0 labels');
  }

  const labelsByLowerName = new Map<string, LabelSpec>();
  for (const [index, entry] of data.entries()) {
    const location = `label entry at index ${index}`;
    const spec = normalizeLabelSpec(entry, location);
    addUniqueLabelSpec(labelsByLowerName, spec, location);
  }

  return Array.from(labelsByLowerName.values());
}
