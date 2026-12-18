import React from 'react';

/**
 * NON-PARTY badge (2026-12-18): marks a name that belongs to a non-party sale
 * (a typed bill-to entity with no ledger, settled into a bank account). Shown
 * in front of the name wherever it appears — fleet, inventory movements,
 * Cash & Bank — matching the chip on the sales list.
 */
export function NonPartyBadge({ className = '' }: { className?: string }) {
  return (
    <span
      className={`inline-flex shrink-0 items-center text-[8px] font-black uppercase tracking-wide px-1.5 py-0.5 rounded-md bg-[var(--color-warning-container)] text-[var(--color-on-warning-container)] align-middle ${className}`}
      title="Non-party sale: the recipient is not a party in the database; the money settled into a bank account"
    >
      Non-Party
    </span>
  );
}
