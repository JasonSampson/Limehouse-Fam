// Dates management has given that Buildium doesn't hold: the property is inactive
// with no management end date, and can't be edited there without reactivating
// it, which starts LeadSimple processes. A date entered in Buildium wins over
// "left". Where only the month was known, the last day of it is used.
// "returned" marks an owner who had left and came back.
export const OWNER_DATES: ReadonlyMap<number, { left: string; returned?: string }> = new Map([
  [605595, { left: "2026-11-30", returned: "2026-06-23" }], // 724 Carolina Avenue
  [627503, { left: "2026-11-30" }], // 718 West Princess Anne Road
]);
