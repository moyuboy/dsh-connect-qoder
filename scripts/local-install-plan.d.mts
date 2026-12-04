export declare function exactVersionOf(spec: unknown): string | null
export declare function installedVersionOf(declaredSpec: unknown, builtVersion: string): string
export declare function versionDrift(
  declaredSpec: unknown,
  diskVersion: string | undefined,
): { declaredSpec: string; diskVersion: string | undefined } | null
