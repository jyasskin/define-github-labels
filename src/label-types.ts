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
    throw new Error(`Invalid hex color ${JSON.stringify(rawColor)}${suffix}: expected 3 or 6 hex digits`);
  }
  return normalized;
}

/**
 * Adds `spec` to `result` if its lowercase name is unseen, skips identical
 * duplicates, and throws if a case-insensitive duplicate has conflicting values.
 */
export function addOrVerifyLabelSpec(
  seenByLowerName: Map<string, LabelSpec>,
  result: LabelSpec[],
  spec: LabelSpec,
  sourceContext?: string,
): void {
  const key = spec.name.toLowerCase();
  const existing = seenByLowerName.get(key);
  if (!existing) {
    seenByLowerName.set(key, spec);
    result.push(spec);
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
 * Validates and normalizes an unknown JSON value into a deduplicated non-empty
 * list of `LabelSpec` entries.
 */
export function validateLabelSpecs(data: unknown): LabelSpec[] {
  if (!Array.isArray(data)) {
    throw new Error('Expected labels JSON to be an array of { name, color, description } objects');
  }
  if (data.length === 0) {
    throw new Error('Labels JSON array is empty; refusing to proceed with 0 labels');
  }

  const result: LabelSpec[] = [];
  const seenByLowerName = new Map<string, LabelSpec>();

  for (const [index, entry] of data.entries()) {
    const labelLocation = `label entry at index ${index}`;
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      throw new Error(`Invalid ${labelLocation}: expected an object`);
    }

    const record = entry as Record<string, unknown>;
    if (typeof record.name !== 'string') {
      throw new Error(`Invalid ${labelLocation}: "name" must be a string`);
    }
    const name = record.name.trim();
    if (name.length === 0) {
      throw new Error(`Invalid ${labelLocation}: "name" must not be empty`);
    }

    if (typeof record.color !== 'string') {
      throw new Error(`Invalid ${labelLocation} (${JSON.stringify(name)}): "color" must be a string`);
    }
    const color = normalizeHexColor(record.color, `label ${JSON.stringify(name)}`);

    let description = '';
    if (record.description !== undefined && record.description !== null) {
      if (typeof record.description !== 'string') {
        throw new Error(
          `Invalid ${labelLocation} (${JSON.stringify(name)}): "description" must be a string or null`,
        );
      }
      description = record.description;
    }

    addOrVerifyLabelSpec(seenByLowerName, result, { name, color, description }, labelLocation);
  }

  return result;
}
