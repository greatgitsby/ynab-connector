import { z } from "zod";
import { PlanSchema, type Plan } from "../wire";
import { result } from "../format";
import type { ToolRegistrar } from "../tool";

export const PlanListSchema = z.object({
  plans: z.array(PlanSchema),
});
export type PlanList = z.infer<typeof PlanListSchema>;

export const computePlanList = (fetched: Plan[]): PlanList => ({
  plans: [...fetched].sort((a, b) =>
    (b.last_modified_on ?? "").localeCompare(a.last_modified_on ?? ""),
  ),
});

export const renderPlanList = (list: PlanList): string => {
  if (!list.plans.length) return "No plans found.";
  return list.plans
    .map(
      (p) =>
        `- ${p.name} (${p.currency_format?.iso_code ?? "USD"}, ${p.first_month?.slice(0, 7)} to ${p.last_month?.slice(0, 7)}, last modified ${p.last_modified_on?.slice(0, 10)}) — id ${p.id}`,
    )
    .join("\n");
};

const DESCRIPTION =
  "List the YNAB plans this connection can see, most recently modified " +
  "first, with id, currency, month range, and last-modified date. YNAB " +
  'renames archived plans to include "(Archived on …)".';

export const registerListPlans = (tools: ToolRegistrar) => {
  tools.read(
    "list_plans",
    {
      title: "List Plans",
      description: DESCRIPTION,
      inputSchema: {},
      outputSchema: PlanListSchema,
    },
    async (_args, c) => {
      const { data } = await c.listPlans();
      const list = computePlanList(data.plans);
      return result(renderPlanList(list), list);
    },
  );
};
