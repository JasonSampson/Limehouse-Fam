import { fetchOwnerLeads } from "../leadsimple/client.js";
import { fetchOwners, fetchPlanFeeEntries } from "../buildium/client.js";
import { groupOwners } from "../kpi/owners.js";
import {
  newDoorRows,
  countNewDoors,
  planConversionRows,
  type OwnerLead,
  type PlanConversionRow,
} from "../kpi/businessDevelopment.js";

export const BDM_ROLE = "business_development_manager";

// Reading the whole lead pipeline is ~40 rate-limited requests, so a
// drill-down reuses a recent read instead of repeating it on every click.
const CACHE_MS = 10 * 60 * 1000;
let cache: { at: number; leads: Promise<OwnerLead[]> } | null = null;

export async function loadOwnerLeads(): Promise<OwnerLead[]> {
  if (!cache || Date.now() - cache.at > CACHE_MS) {
    const leads = fetchOwnerLeads().then((result) => {
      if (!result.connected || !result.data) throw new Error(result.error ?? "LeadSimple isn't connected.");
      return result.data;
    });
    leads.catch(() => {
      cache = null;
    });
    cache = { at: Date.now(), leads };
  }
  return cache.leads;
}

export async function loadPlanConversions(from: string, to: string): Promise<PlanConversionRow[]> {
  // A year of history before the window: needed both to see that an owner was
  // on Plan first and to rule out anyone who was already on Plus.
  const lookback = new Date(`${from}T00:00:00Z`);
  lookback.setUTCFullYear(lookback.getUTCFullYear() - 1);
  const [owners, entries] = await Promise.all([
    fetchOwners(),
    fetchPlanFeeEntries(lookback.toISOString().slice(0, 10), to),
  ]);
  return planConversionRows(groupOwners(owners), entries, from, to);
}

type WriteSnapshot = (
  role: string,
  kpiName: string,
  period: string,
  periodStart: string,
  periodEnd: string,
  hasData: boolean,
  actualValue: number | null,
  targetValue: number,
  higherIsBetter: boolean,
  sourceSystem: string
) => Promise<void>;

// Three KPIs are not computed, pending decisions; each can be entered as an
// override meanwhile:
//   - Comebacks: nothing records a cancellation date.
//   - Pipeline Accuracy: LeadSimple does not expose lead notes.
//   - Lead Response Time: LeadSimple's first_contacted_at is often empty for
//     leads that were in fact called (checked 2026-12-28), so the average is
//     wrong. leadResponseRows is ready once "first contact" is defined.
export async function syncBusinessDevelopmentKpis(
  write: WriteSnapshot,
  period: string,
  periodStart: string,
  periodEnd: string,
  asOfDate: string
): Promise<void> {
  const leads = await loadOwnerLeads();
  const doors = countNewDoors(newDoorRows(leads, periodStart, asOfDate));
  await write(BDM_ROLE, "New Doors Signed", period, periodStart, periodEnd, true, doors, 30, true, "lead_simple");

  const conversions = (await loadPlanConversions(periodStart, asOfDate)).length;
  await write(BDM_ROLE, "Plan-to-Plus Conversions", period, periodStart, periodEnd, true, conversions, 9, true, "buildium");
}
