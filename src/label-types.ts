import * as z from 'zod';

// Unknown properties from external label JSON files are intentionally stripped
// by z.object().
export const LabelSpecSchema = z.object({
  name: z
    .string()
    .min(1, { error: 'Label name must not be empty' })
    // GitHub's REST API reference does not document a maximum label name length,
    // but GitHub's label form HTML sets `data-maxlength="50"` on
    // `input[name="label[name]"]` and the API rejects longer names with 422.
    .max(50, {
      error: (iss) =>
        `Label name exceeds GitHub's 50-character limit (${String(iss.input).length} characters)`,
    })
    // `encodeURIComponent('.')` and `encodeURIComponent('..')` are unencoded,
    // so allowing dot-only path segments would normalize PATCH label URLs upward.
    .refine((val) => val !== '.' && val !== '..', {
      error: 'Label name must not be "." or ".."',
    }),
  color: z
    .string()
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
 * Parses and normalizes an unknown JSON value (or raw label object array) into
 * a deduplicated non-empty list of `LabelSpec` entries.
 */
export function parseLabelSpecs(data: unknown): LabelSpec[] {
  const parsed = z.array(LabelSpecSchema).min(1).safeParse(data);
  if (!parsed.success) {
    throw new Error(`Invalid labels:\n${z.prettifyError(parsed.error)}`);
  }

  const labelsByLowerName = new Map<string, LabelSpec>();
  for (const [index, spec] of parsed.data.entries()) {
    // JS has no built-in Unicode case-folding function, so use locale-independent
    // `toLowerCase()` for case-insensitive Map keys.
    const key = spec.name.toLowerCase();
    const existing = labelsByLowerName.get(key);
    if (!existing) {
      labelsByLowerName.set(key, spec);
      continue;
    }

    if (
      existing.name === spec.name &&
      existing.color === spec.color &&
      existing.description === spec.description
    ) {
      continue;
    }

    throw new Error(
      `Conflicting definitions for label ${JSON.stringify(spec.name)} at index ${index}: ` +
        `existing=${JSON.stringify(existing)} vs new=${JSON.stringify(spec)}`,
    );
  }

  return Array.from(labelsByLowerName.values());
}
