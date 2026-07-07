/**
 * `Provider.username` is NOT NULL + unique with no DB default, so
 * ProviderRepository.createVerified must seed *something* at signup before
 * the provider has chosen a real one — this is that deterministic formula.
 * Because the column can never be null, "has this provider already set a
 * real username" can't be answered with a null-check: it's answered by
 * recomputing this placeholder from the provider's own (unique) phone and
 * checking whether the stored username still matches it. As long as it does,
 * the set-once endpoint (Phase 7) is looking at signup's own placeholder, not
 * a provider-chosen value, and may proceed; once it doesn't match, the
 * provider has already exercised their one shot.
 */
export function derivePlaceholderUsername(phone: string): string {
  return `provider-${phone.replace(/\D/g, '')}`;
}
