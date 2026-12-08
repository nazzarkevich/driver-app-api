export type PickupBucket =
  'driver' | 'courier' | 'staff' | 'unknown' | 'incomplete' | 'uncollected';
export interface CollectionTotals {
  driverCollectedCount: number;
  courierCollectedCount: number;
  staffCollectedCount: number;
  unknownCollectedCount: number;
  incompletePickupCount: number;
  uncollectedCount: number;
}
export interface DashboardDriver {
  id: number;
  firstName: string;
  lastName: string;
  phone: string | null;
  assigned: boolean;
  isDeleted: boolean;
  collectedParcelCount: number;
}
export interface PickupAggregate {
  journeyId: number;
  driverId: number | null;
  bucket: PickupBucket;
  count: number;
  weight: unknown;
}
export interface DashboardJourney {
  id: number;
  journeyNumber: string;
  status: string;
  departureDate: Date;
  startCountry: { isoCode: string };
  endCountry: { isoCode: string };
  vehicle: { make: string; model: string; plateNumber: string };
  hasTrailer: boolean;
  parcelCount: number;
  totalWeightKg: number;
  weightTargetKg: number;
  weightProgressPercent: number;
  drivers: DashboardDriver[];
  collections: CollectionTotals;
}
export function pagination(
  totalCount: number,
  requestedPage: number,
  limit: number,
) {
  const pageCount = Math.ceil(totalCount / limit);
  const currentPage = Math.min(requestedPage, Math.max(1, pageCount));
  return {
    currentPage,
    pageCount,
    totalCount,
    isFirstPage: currentPage === 1,
    isLastPage: currentPage >= pageCount,
    previousPage: currentPage > 1 ? currentPage - 1 : null,
    nextPage: currentPage < pageCount ? currentPage + 1 : null,
  };
}
export function collectionTotals(rows: PickupAggregate[]): CollectionTotals {
  const count = (bucket: PickupBucket) =>
    rows
      .filter((row) => row.bucket === bucket)
      .reduce((sum, row) => sum + row.count, 0);
  return {
    driverCollectedCount: count('driver'),
    courierCollectedCount: count('courier'),
    staffCollectedCount: count('staff'),
    unknownCollectedCount: count('unknown'),
    incompletePickupCount: count('incomplete'),
    uncollectedCount: count('uncollected'),
  };
}
