import { describe, expect, it } from 'vitest';
import { createAccountOperationGuard } from './accountOperationGuard';

describe('createAccountOperationGuard', () => {
  it('keeps tokens valid within the same scope and treats same-scope setScope as a no-op', () => {
    const guard = createAccountOperationGuard('game-1:uid_a');
    const token = guard.capture();

    expect(guard.getScope()).toBe('game-1:uid_a');
    expect(guard.isCurrent(token)).toBe(true);
    expect(guard.setScope('game-1:uid_a')).toBe(false);
    expect(guard.isCurrent(token)).toBe(true);
  });

  it('invalidates prior tokens on scope change including A -> B -> A re-entry', () => {
    const guard = createAccountOperationGuard('game-1:uid_a');
    const tokenA1 = guard.capture();

    expect(guard.setScope('game-1:uid_b')).toBe(true);
    expect(guard.isCurrent(tokenA1)).toBe(false);

    const tokenB = guard.capture();
    expect(guard.isCurrent(tokenB)).toBe(true);

    // Returning to Account A must NOT revive tokenA1.
    expect(guard.setScope('game-1:uid_a')).toBe(true);
    expect(guard.isCurrent(tokenB)).toBe(false);
    expect(guard.isCurrent(tokenA1)).toBe(false);

    const tokenA2 = guard.capture();
    expect(guard.isCurrent(tokenA2)).toBe(true);
  });

  it('invalidates tokens on gameId/slug change and sign-out scope change', () => {
    const guard = createAccountOperationGuard('game-1:uid_a');
    const tokenGame1 = guard.capture();

    expect(guard.setScope('game-2:uid_a')).toBe(true);
    expect(guard.isCurrent(tokenGame1)).toBe(false);

    const tokenGame2 = guard.capture();
    expect(guard.setScope('game-2:anonymous')).toBe(true);
    expect(guard.isCurrent(tokenGame2)).toBe(false);
  });

  it('invalidates in-flight tokens on dispose() and does not revive them on activate()', () => {
    const guard = createAccountOperationGuard('game-1:uid_a');
    const tokenBeforeUnmount = guard.capture();

    guard.dispose();
    expect(guard.isCurrent(tokenBeforeUnmount)).toBe(false);

    // React Strict Mode remount calls activate() again.
    guard.activate();
    expect(guard.isCurrent(tokenBeforeUnmount)).toBe(false);

    const tokenAfterRemount = guard.capture();
    expect(guard.isCurrent(tokenAfterRemount)).toBe(true);
  });
});
