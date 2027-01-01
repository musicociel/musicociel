export type SchemaValidator = ((value: unknown) => boolean) & {
  errors?: Array<{
    instancePath?: string;
    message?: string;
    params?: { additionalProperty?: unknown; missingProperty?: unknown };
  }> | null;
};

export function validationDetails(validator: SchemaValidator): string {
  return (
    validator.errors
      ?.map((error) => {
        const path = error.instancePath || "/";
        const { additionalProperty, missingProperty } = error.params ?? {};
        if (typeof additionalProperty === "string")
          return `${path} unknown property "${additionalProperty}"`;
        if (typeof missingProperty === "string")
          return `${path} missing property "${missingProperty}"`;
        return `${path} ${error.message ?? "invalid value"}`;
      })
      .join("; ") ?? "invalid value"
  );
}

export function validated<T>(
  value: unknown,
  validator: SchemaValidator,
  label: string,
): T {
  if (!validator(value))
    throw new Error(
      `${label} schema validation failed: ${validationDetails(validator)}`,
    );
  return value as T;
}
