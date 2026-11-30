import type { Account, Category, Payee, Transaction } from "./wire";

export const USD_SETTINGS = {
  settings: {
    currency_format: { iso_code: "USD", decimal_digits: 2 },
  },
};

export const makeAccount = (
  over: Partial<Account> & { id: string },
): Account => ({
  name: over.id,
  type: "checking",
  on_budget: true,
  closed: false,
  note: null,
  balance: 0,
  cleared_balance: 0,
  uncleared_balance: 0,
  transfer_payee_id: null,
  deleted: false,
  ...over,
});

export const makeCategory = (
  over: Partial<Category> & { id: string; name: string },
): Category => ({
  category_group_id: "g1",
  category_group_name: "Subscriptions",
  hidden: false,
  internal: false,
  deleted: false,
  budgeted: 0,
  activity: 0,
  balance: 0,
  ...over,
});

export const makePayee = (
  over: Partial<Payee> & { id: string; name: string },
): Payee => ({
  transfer_account_id: null,
  deleted: false,
  ...over,
});

export const makeTx = (
  over: Partial<Transaction> & { id: string },
): Transaction => ({
  date: "2026-11-01",
  amount: -1000,
  memo: null,
  cleared: "cleared",
  approved: true,
  flag_color: null,
  flag_name: null,
  account_id: "a1",
  account_name: "Checking",
  payee_id: null,
  payee_name: null,
  category_id: null,
  category_name: null,
  transfer_account_id: null,
  transfer_transaction_id: null,
  matched_transaction_id: null,
  import_id: null,
  import_payee_name: null,
  import_payee_name_original: null,
  debt_transaction_type: null,
  deleted: false,
  subtransactions: [],
  ...over,
});
