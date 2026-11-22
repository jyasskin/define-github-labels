import { containsControlChars, quoteForLog } from './cli-utils.ts';

/**
 * Canonical specification for a repository label parsed from GitHub settings
 * or provided as JSON input.
 */
export interface LabelSpec {
  name: string;
  /** Six lowercase hex digits without a leading `#` (e.g. `"d73a4a"`). */
  color: string;
  description: string;
}

export interface RawLabelSpecInput {
  name: string;
  color: string;
  description?: string | null;
}

/**
 * Normalizes a CSS/GitHub hex color string (`"#abc"`, `"#FBA711"`, `"008672"`)
 * to 6 lowercase hexadecimal characters without a leading `#`.
 */
export function normalizeHexColor(rawColor: string, context?: string): string {
  const trimmed = rawColor.trim().replace(/^#/, '').toLowerCase();
  let normalized = trimmed;
  if (/^[0-9a-f]{3}$/.test(trimmed)) {
    normalized = [...trimmed].map((ch) => ch + ch).join('');
  }
  if (!/^[0-9a-f]{6}$/.test(normalized)) {
    const suffix = context ? ` (${context})` : '';
    throw new Error(
      `Invalid hex color ${quoteForLog(rawColor)}${suffix}: expected 3 or 6 hex digits`,
    );
  }
  return normalized;
}

/**
 * Normalizes and validates a single label definition, rejecting empty names,
 * invalid hex colors, and control characters in names or descriptions.
 */
export function normalizeLabelSpec(raw: RawLabelSpecInput, context?: string): LabelSpec {
  const contextSuffix = context ? ` in ${context}` : '';
  if (containsControlChars(raw.name)) {
    throw new Error(
      `Label name ${quoteForLog(raw.name)}${contextSuffix} contains control characters`,
    );
  }
  const name = raw.name.trim();
  if (name.length === 0) {
    throw new Error(`Label name must not be empty${contextSuffix}`);
  }

  const labelContext = `label ${quoteForLog(name)}${contextSuffix}`;
  const color = normalizeHexColor(raw.color, labelContext);
  const description = raw.description ?? '';
  if (containsControlChars(description)) {
    throw new Error(`Description for ${labelContext} contains control characters`);
  }

  return { name, color, description };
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
    `Conflicting definitions for label ${quoteForLog(spec.name)}${context}: ` +
      `existing=${quoteForLog(JSON.stringify(existing))} vs new=${quoteForLog(JSON.stringify(spec))}`,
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
    const labelLocation = `label entry at index ${index}`;
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      throw new Error(`Invalid ${labelLocation}: expected an object`);
    }

    const record = entry as Record<string, unknown>;
    if (typeof record.name !== 'string') {
      throw new Error(`Invalid ${labelLocation}: "name" must be a string`);
    }
    if (typeof record.color !== 'string') {
      throw new Error(
        `Invalid ${labelLocation} (${quoteForLog(record.name)}): "color" must be a string`,
      );
    }
    if (
      record.description !== undefined &&
      record.description !== null &&
      typeof record.description !== 'string'
    ) {
      throw new Error(
        `Invalid ${labelLocation} (${quoteForLog(record.name)}): "description" must be a string or null`,
      );
    }

    const spec = normalizeLabelSpec(
      {
        name: record.name,
        color: record.color,
        description: record.description,
      },
      labelLocation,
    );
    addUniqueLabelSpec(labelsByLowerName, spec, labelLocation);
  }

  return Array.from(labelsByLowerName.values());
}
