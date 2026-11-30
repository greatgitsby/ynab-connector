import { z } from "zod";
import { includeIdsParam, monthParam, planIdParam } from "../schemas";
import type { PlanDetail, Transaction } from "../wire";
import {
  monthEndDate,
  resolveMonthRange,
  resolveMonthWindow,
} from "../month-window";
import { isInflowRta, isUncategorizedInternal } from "../predicates";
import { result, padMoney } from "../format";
import type { ToolRegistrar } from "../tool";

const MonthlySchema = z.record(z.string(), z.number());

const PayeeIncomeRowSchema = z.object({
  label: z.string(),
  monthly: MonthlySchema,
});
export type PayeeIncomeRow = z.infer<typeof PayeeIncomeRowSchema>;

const ExpenseCategoryRowSchema = z.object({
  id: z.string(),
  label: z.string(),
  group_name: z.string(),
  monthly: MonthlySchema,
});
export type ExpenseCategoryRow = z.infer<typeof ExpenseCategoryRowSchema>;

const ExpenseGroupSchema = z.object({
  name: z.string(),
  rows: z.array(ExpenseCategoryRowSchema),
  monthly: MonthlySchema,
});
export type ExpenseGroup = z.infer<typeof ExpenseGroupSchema>;

export const IncomeExpensePivotSchema = z.object({
  plan_name: z.string(),
  iso: z.string(),
  window: z.array(z.string()),
  truncation_note: z.string().nullable(),
  income: z.object({
    rows: z.array(PayeeIncomeRowSchema),
    monthly: MonthlySchema,
  }),
  uncategorized: ExpenseCategoryRowSchema.nullable(),
  groups: z.array(ExpenseGroupSchema),
  totals: z.object({
    expense: MonthlySchema,
    net: MonthlySchema,
  }),
});
export type IncomeExpensePivot = z.infer<typeof IncomeExpensePivotSchema>;

export interface ComputeOpts {
  since: string;
  until: string;
}

const sumValues = (m: Record<string, number>): number =>
  Object.values(m).reduce((s, v) => s + v, 0);

const hasNonZero = (m: Record<string, number>): boolean =>
  Object.values(m).some((v) => v !== 0);

export const computeIncomeExpensePivot = (
  plan: PlanDetail,
  transactions: Transaction[],
  opts: ComputeOpts,
): IncomeExpensePivot => {
  const iso = plan.currency_format?.iso_code ?? "USD";
  const win = resolveMonthWindow(plan.months ?? [], opts.since, opts.until);
  const window = win.present;
  const monthsInWindow = win.months;
  const winSet = new Set(window);

  // Locate the Inflow: Ready to Assign category id by scanning per-month
  // categories (category_groups[].categories comes back null on /plans/{id}).
  const inflowRtaId =
    monthsInWindow.flatMap((m) => m.categories ?? []).find(isInflowRta)?.id ??
    null;

  const incomeByPayee = new Map<string, PayeeIncomeRow>();
  const addIncome = (payee: string | null, date: string, amount: number) => {
    const mKey = `${date.slice(0, 7)}-01`;
    if (!winSet.has(mKey)) return;
    const label = payee ?? "(no payee)";
    let row = incomeByPayee.get(label);
    if (!row) {
      row = { label, monthly: {} };
      incomeByPayee.set(label, row);
    }
    row.monthly[mKey] = (row.monthly[mKey] ?? 0) + amount;
  };
  if (inflowRtaId) {
    for (const t of transactions) {
      if (t.subtransactions?.length) {
        for (const sub of t.subtransactions) {
          if (sub.category_id === inflowRtaId) {
            addIncome(
              sub.payee_name ?? t.payee_name ?? null,
              t.date,
              sub.amount,
            );
          }
        }
      } else if (t.category_id === inflowRtaId) {
        addIncome(t.payee_name ?? null, t.date, t.amount);
      }
    }
  }

  const groupNameById = new Map<string, string>();
  const groupOrder: string[] = [];
  const hiddenGroupIds = new Set<string>();
  for (const grp of plan.category_groups ?? []) {
    if (grp.deleted) continue;
    groupNameById.set(grp.id, grp.name);
    if (grp.hidden) hiddenGroupIds.add(grp.id);
    else groupOrder.push(grp.name);
  }

  const expenseRows = new Map<string, ExpenseCategoryRow>();
  let uncategorized: ExpenseCategoryRow | null = null;
  for (const m of monthsInWindow) {
    for (const cat of m.categories ?? []) {
      if (cat.deleted || cat.hidden || isInflowRta(cat)) continue;
      if (isUncategorizedInternal(cat)) {
        uncategorized ??= {
          id: cat.id,
          label: "Uncategorized Transactions",
          group_name: "",
          monthly: {},
        };
        uncategorized.monthly[m.month] = cat.activity;
        continue;
      }
      if (hiddenGroupIds.has(cat.category_group_id)) continue;
      const group_name =
        groupNameById.get(cat.category_group_id) ?? "(no group)";
      let row = expenseRows.get(cat.id);
      if (!row) {
        row = { id: cat.id, label: cat.name, group_name, monthly: {} };
        expenseRows.set(cat.id, row);
      }
      row.monthly[m.month] = cat.activity;
    }
  }
  for (const [id, row] of expenseRows) {
    if (!hasNonZero(row.monthly)) expenseRows.delete(id);
  }
  if (uncategorized && !hasNonZero(uncategorized.monthly)) {
    uncategorized = null;
  }

  const incomeTotal: Record<string, number> = {};
  for (const r of incomeByPayee.values()) {
    for (const k of window) {
      incomeTotal[k] = (incomeTotal[k] ?? 0) + (r.monthly[k] ?? 0);
    }
  }
  const incomeRowsSorted = [...incomeByPayee.values()].sort(
    (a, b) => sumValues(b.monthly) - sumValues(a.monthly),
  );

  const rowsByGroup = new Map<string, ExpenseCategoryRow[]>();
  for (const row of expenseRows.values()) {
    const arr = rowsByGroup.get(row.group_name);
    if (arr) arr.push(row);
    else rowsByGroup.set(row.group_name, [row]);
  }
  const expenseTotal: Record<string, number> = {};
  if (uncategorized) {
    for (const k of window) {
      expenseTotal[k] =
        (expenseTotal[k] ?? 0) + (uncategorized.monthly[k] ?? 0);
    }
  }
  const groups: ExpenseGroup[] = [];
  for (const groupName of groupOrder) {
    const rows = rowsByGroup.get(groupName);
    if (!rows?.length) continue;
    rows.sort((a, b) => sumValues(a.monthly) - sumValues(b.monthly));
    const monthly: Record<string, number> = {};
    for (const r of rows) {
      for (const k of window) {
        const v = r.monthly[k] ?? 0;
        monthly[k] = (monthly[k] ?? 0) + v;
        expenseTotal[k] = (expenseTotal[k] ?? 0) + v;
      }
    }
    groups.push({ name: groupName, rows, monthly });
  }

  const netByMonth: Record<string, number> = {};
  for (const k of window) {
    netByMonth[k] = (incomeTotal[k] ?? 0) + (expenseTotal[k] ?? 0);
  }

  return {
    plan_name: plan.name,
    iso,
    window,
    truncation_note: win.truncation_note,
    income: { rows: incomeRowsSorted, monthly: incomeTotal },
    uncategorized,
    groups,
    totals: { expense: expenseTotal, net: netByMonth },
  };
};

export interface RenderOpts {
  includeIds: boolean;
}

const COL_W = 13;
const LABEL_W = 28;

const truncateLabel = (label: string): string =>
  label.length > LABEL_W - 1 ? `${label.slice(0, LABEL_W - 2)}…` : label;

const rowLine = (
  label: string,
  monthly: Record<string, number>,
  window: string[],
  iso: string,
): string => {
  let total = 0;
  const parts: string[] = [];
  for (const k of window) {
    const v = monthly[k] ?? 0;
    total += v;
    parts.push(padMoney(v, COL_W, iso));
  }
  const avg = window.length ? total / window.length : 0;
  return `${truncateLabel(label).padEnd(LABEL_W)}${parts.join("")}${padMoney(avg, COL_W, iso)}${padMoney(total, COL_W, iso)}`;
};

export const renderIncomeExpensePivot = (
  pivot: IncomeExpensePivot,
  opts: RenderOpts,
): string => {
  const { window, iso, plan_name, income, uncategorized, groups, totals } =
    pivot;
  const winStart = window[0] ?? "(none)";
  const winEnd = window[window.length - 1] ?? "(none)";
  const out: string[] = [];

  out.push(
    `Income v Expense: ${plan_name} — ${window.length} months (${winStart.slice(0, 7)} to ${winEnd.slice(0, 7)})`,
  );
  if (pivot.truncation_note) out.push(pivot.truncation_note);
  out.push("");

  const headerCols =
    window.map((k) => k.slice(0, 7).padStart(COL_W)).join("") +
    "Average".padStart(COL_W) +
    "Total".padStart(COL_W);
  out.push(`${"".padEnd(LABEL_W)}${headerCols}`);

  out.push("");
  out.push("## Income (by payee)");
  if (!income.rows.length) {
    out.push("(no Inflow: Ready to Assign transactions in window)");
  } else {
    for (const r of income.rows) {
      out.push(rowLine(r.label, r.monthly, window, iso));
    }
    if (income.rows.length > 1) {
      out.push(rowLine("Total Income", income.monthly, window, iso));
    }
  }
  out.push("");

  out.push("## Expense (by category, grouped)");
  if (uncategorized) {
    out.push("");
    const label = opts.includeIds
      ? `${uncategorized.label} — id ${uncategorized.id}`
      : uncategorized.label;
    out.push(rowLine(label, uncategorized.monthly, window, iso));
  }
  for (const grp of groups) {
    out.push("");
    out.push(`[${grp.name}]`);
    for (const r of grp.rows) {
      const label = opts.includeIds
        ? `  ${r.label} — id ${r.id}`
        : `  ${r.label}`;
      out.push(rowLine(label, r.monthly, window, iso));
    }
    out.push(rowLine(`Total ${grp.name}`, grp.monthly, window, iso));
  }
  out.push("");
  out.push(rowLine("Total Expense", totals.expense, window, iso));
  out.push(rowLine("Net Income", totals.net, window, iso));

  return out.join("\n").trimEnd();
};

const DESCRIPTION =
  "Reflect: income against expense for each month in a range (default the " +
  "3 months ending with the current month, YNAB's default). Income rows are " +
  "payees of transactions categorized as Inflow: Ready to Assign. Expense " +
  "rows are each non-Inflow category with activity in the range, grouped by " +
  "category group with subtotals. Each row has Average and Total columns. " +
  "Net Income is Total Income plus Total Expense for each month; expense " +
  "activity is already negative.";

export const registerReflectIncomeExpense = (tools: ToolRegistrar) => {
  tools.read(
    "reflect_income_expense",
    {
      title: "Reflect: Income vs Expense",
      description: DESCRIPTION,
      inputSchema: {
        plan_id: planIdParam,
        since_month: monthParam.optional(),
        until_month: monthParam.optional().default("current"),
        include_ids: includeIdsParam,
      },
      outputSchema: IncomeExpensePivotSchema,
    },
    async ({ plan_id, since_month, until_month, include_ids }, c) => {
      const range = resolveMonthRange(since_month, until_month, 3);
      const [planRes, txRes] = await Promise.all([
        c.getPlan(plan_id),
        c.listTransactions(plan_id, {
          sinceDate: range.since,
          untilDate: monthEndDate(range.until),
        }),
      ]);
      const pivot = computeIncomeExpensePivot(
        planRes.data.plan,
        txRes.data.transactions,
        range,
      );
      return result(
        renderIncomeExpensePivot(pivot, { includeIds: include_ids }),
        pivot,
      );
    },
  );
};
