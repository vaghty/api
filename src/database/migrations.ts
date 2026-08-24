import { InitialSchema1783387893601 } from './migrations/1783387893601-InitialSchema';
import { AddExclusionConstraints1783387953601 } from './migrations/1783387953601-AddExclusionConstraints';
import { AddDisputeResolutionNote1783388013601 } from './migrations/1783388013601-AddDisputeResolutionNote';
import { SyncPendingEntityColumns1784336458321 } from './migrations/1784336458321-SyncPendingEntityColumns';
import { ProviderApprovedByDefault1784337000000 } from './migrations/1784337000000-ProviderApprovedByDefault';
import { AddProviderCalendarFeedToken1784500000000 } from './migrations/1784500000000-AddProviderCalendarFeedToken';
import { AddProviderReminderTemplates1784500100000 } from './migrations/1784500100000-AddProviderReminderTemplates';
import { AddPlatformSettings1784600000000 } from './migrations/1784600000000-AddPlatformSettings';
import { AddLedger1784600100000 } from './migrations/1784600100000-AddLedger';
import { AddVandarCredentials1784600200000 } from './migrations/1784600200000-AddVandarCredentials';
import { AddDepositsAndAttribution1784600300000 } from './migrations/1784600300000-AddDepositsAndAttribution';
import { AddSettlementRequests1784600400000 } from './migrations/1784600400000-AddSettlementRequests';
import { AddPayoutAccountsAndSettlements1784600500000 } from './migrations/1784600500000-AddPayoutAccountsAndSettlements';
import { AddRefundsAndCredibility1784600600000 } from './migrations/1784600600000-AddRefundsAndCredibility';
import { AddReconciliationRuns1784600700000 } from './migrations/1784600700000-AddReconciliationRuns';
import { AddRevenueLines1784600800000 } from './migrations/1784600800000-AddRevenueLines';
import { AddSettlementRequestedNotificationTemplate1787250100000 } from './migrations/1787250100000-AddSettlementRequestedNotificationTemplate';
import { AddPhotoVariantsAndCrmIndex1787336000000 } from './migrations/1787336000000-AddPhotoVariantsAndCrmIndex';
import { AddWalletAppliedToReservations1787400000000 } from './migrations/1787400000000-AddWalletAppliedToReservations';
import { AddLeads1787600000000 } from './migrations/1787600000000-AddLeads';
import { AddDiscoveryAndVerticals1787500000000 } from './migrations/1787500000000-AddDiscoveryAndVerticals';
import { AddReviews1787400100000 } from './migrations/1787400100000-AddReviews';

/**
 * Every migration, in execution order, as importable classes.
 *
 * The production DataSource globs `dist/database/migrations/*.js`, which
 * cannot be used from a test that never runs `yarn build` — so the
 * testcontainers harness used to hard-code an inline list instead, and that
 * list silently stopped at migration three. Integration tests were therefore
 * running against a schema four migrations behind production, which is
 * exactly the kind of gap that lets a broken migration reach production green.
 *
 * `migrations-list.spec.ts` asserts this array matches the files on disk, so
 * forgetting to add one here is a failing test rather than a silent drift.
 */
export const orderedMigrations = [
  InitialSchema1783387893601,
  AddExclusionConstraints1783387953601,
  AddDisputeResolutionNote1783388013601,
  SyncPendingEntityColumns1784336458321,
  ProviderApprovedByDefault1784337000000,
  AddProviderCalendarFeedToken1784500000000,
  AddProviderReminderTemplates1784500100000,
  AddPlatformSettings1784600000000,
  AddLedger1784600100000,
  AddVandarCredentials1784600200000,
  AddDepositsAndAttribution1784600300000,
  AddSettlementRequests1784600400000,
  AddPayoutAccountsAndSettlements1784600500000,
  AddRefundsAndCredibility1784600600000,
  AddReconciliationRuns1784600700000,
  AddRevenueLines1784600800000,
  AddSettlementRequestedNotificationTemplate1787250100000,
  AddPhotoVariantsAndCrmIndex1787336000000,
  AddWalletAppliedToReservations1787400000000,
  AddReviews1787400100000,
  AddDiscoveryAndVerticals1787500000000,
  AddLeads1787600000000,
];
