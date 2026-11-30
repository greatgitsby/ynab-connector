import { z } from "zod";
import { planIdParam } from "../schemas";
import type { YnabClient } from "../ynab";
import type { Payee } from "../wire";
import { batchHeader, errorMessage, result } from "../format";
import { normalizeName } from "../resolve";
import type { ToolRegistrar } from "../tool";

const RenameResultSchema = z.discriminatedUnion("ok", [
  z.object({
    ok: z.literal(true),
    payee_id: z.string(),
    before_name: z.string(),
    after_name: z.string(),
  }),
  z.object({ ok: z.literal(false), payee_id: z.string(), error: z.string() }),
]);
export type RenameResult = z.infer<typeof RenameResultSchema>;

export const RenamePayeesResultSchema = z.object({
  results: z.array(RenameResultSchema),
});
export type RenamePayeesResult = z.infer<typeof RenamePayeesResultSchema>;

const RenameInputSchema = z.object({
  payee_id: z.string(),
  name: z.string().trim().min(1).max(500),
});
export type RenameInput = z.infer<typeof RenameInputSchema>;

export const renameRefusal = (
  input: RenameInput,
  payees: Payee[],
): string | null => {
  const payee = payees.find((p) => p.id === input.payee_id && !p.deleted);
  if (!payee) return "No such payee.";
  if (payee.transfer_account_id) {
    return "Transfer payees take their name from the account; rename the account in YNAB instead.";
  }
  const name = normalizeName(input.name);
  const taken = payees.find(
    (p) => !p.deleted && p.id !== payee.id && normalizeName(p.name) === name,
  );
  if (taken) {
    return `Payee "${taken.name}" (id ${taken.id}) already has that name; use merge_payees to combine them.`;
  }
  return null;
};

export const applyRenamePayees = async (
  client: YnabClient,
  planId: string,
  renames: RenameInput[],
): Promise<RenamePayeesResult> => {
  const { data } = await client.listPayees(planId);
  const payees = [...data.payees];
  const results: RenameResult[] = [];
  for (const input of renames) {
    const refusal = renameRefusal(input, payees);
    if (refusal) {
      results.push({ ok: false, payee_id: input.payee_id, error: refusal });
      continue;
    }
    const i = payees.findIndex((p) => p.id === input.payee_id);
    try {
      const updated = await client.updatePayee(planId, input.payee_id, {
        name: input.name.trim(),
      });
      results.push({
        ok: true,
        payee_id: input.payee_id,
        before_name: payees[i].name,
        after_name: updated.data.payee.name,
      });
      payees[i] = updated.data.payee;
    } catch (e) {
      results.push({
        ok: false,
        payee_id: input.payee_id,
        error: errorMessage(e),
      });
    }
  }
  return { results };
};

export const renderRenamePayeesResult = (out: RenamePayeesResult): string => {
  const header = batchHeader("Renamed", out.results, "payee");
  const lines = out.results.map((r) =>
    r.ok
      ? `- [ok] "${r.before_name}" → "${r.after_name}" — id ${r.payee_id}`
      : `- [error] payee ${r.payee_id}: ${r.error}`,
  );
  return [header, ...lines].join("\n");
};

const DESCRIPTION =
  "Rename one or more payees. Every transaction on a payee shows the new " +
  "name. Find payee ids with list_payees or review_payees. Refuses a name " +
  "another payee already has (use merge_payees to combine them) and " +
  "transfer payees, which are named after their account. A failed rename " +
  "doesn't stop the rest, and the response reports each one. Requires " +
  "write access; a read-only connection must be reconnected to use this tool.";

export const registerRenamePayees = (tools: ToolRegistrar) => {
  tools.write(
    "rename_payees",
    {
      title: "Rename Payees",
      description: DESCRIPTION,
      inputSchema: {
        plan_id: planIdParam,
        renames: z.array(RenameInputSchema).min(1),
      },
      outputSchema: RenamePayeesResultSchema,
    },
    async ({ plan_id, renames }, c) => {
      const out = await applyRenamePayees(c, plan_id, renames);
      return result(renderRenamePayeesResult(out), out);
    },
  );
};
