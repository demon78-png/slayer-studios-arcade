export interface AccountOperationToken {
  readonly scopeKey: string;
  readonly generation: number;
}

/**
 * Lightweight generation-based guard for account-scoped async UI operations
 * in components that remain mounted across account transitions (e.g. PublicLayout).
 *
 * Guarantees:
 * - Every scope change (e.g. UID or route param change) increments `generation`,
 *   preventing A -> B -> A re-entry from accepting stale completions.
 * - Unmount / Strict Mode cleanup calls `dispose()`, invalidating in-flight operations.
 */
export function createAccountOperationGuard(initialScopeKey = '') {
  let active = true;
  let scopeKey = initialScopeKey;
  let generation = 0;

  return {
    activate(): void {
      active = true;
    },

    dispose(): void {
      active = false;
      generation += 1;
    },

    /**
     * Updates the active scope key. Returns true when the scope changed
     * (and invalidates all previously captured tokens).
     */
    setScope(nextScopeKey: string): boolean {
      if (scopeKey === nextScopeKey) {
        return false;
      }
      scopeKey = nextScopeKey;
      generation += 1;
      return true;
    },

    capture(): AccountOperationToken {
      return { scopeKey, generation };
    },

    isCurrent(token: AccountOperationToken): boolean {
      return active && token.scopeKey === scopeKey && token.generation === generation;
    },

    getScope(): string {
      return scopeKey;
    },
  };
}
