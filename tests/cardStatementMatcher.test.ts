import { describe, expect, it } from 'vitest';
import {
  matchStatementToProject,
  parseCardStatementCsv,
} from '../src/services/csv/cardStatementMatcher';
import type { Expense } from '../src/types/models';

const project = { startDate: '2026-12-10', endDate: '2026-12-13' };
const date = '2026-12-11';
const timestamp = `${date}T00:00:00Z`;

function expense(entryType: Expense['entryType'], amount: number): Expense {
  return {
    id: entryType,
    siteTripId: 'project',
    entryType,
    category: 'lodging',
    vendor: 'Example Hotel',
    date,
    amount,
    currency: 'USD',
    inputMethod: 'text',
    reviewStatus: 'confirmed',
    createdAt: timestamp,
    updatedAt: timestamp,
  };
}

function statementRows(debit: number | '', credit: number | '') {
  return parseCardStatementCsv(`Date,Description,Debit,Credit\n${date},Example Hotel,${debit},${credit}`);
}

describe('card statement transaction direction', () => {
  it.each([100, 110])('does not match a 100-dollar statement refund to a %i-dollar charge', (amount) => {
    const rows = statementRows('', 100);
    expect(rows[0]?.isCredit).toBe(true);
    const report = matchStatementToProject(rows, [expense('charge', amount)], project);

    expect(report.matched).toEqual([]);
    expect(report.amountMismatches).toEqual([]);
    expect(report.missingReceipts.map((item) => item.row.isCredit)).toEqual([true]);
  });

  it('does not match a statement charge to a logged refund', () => {
    const report = matchStatementToProject(statementRows(100, ''), [expense('refund', 100)], project);
    expect(report.matched).toEqual([]);
    expect(report.missingReceipts.map((item) => item.row.isCredit)).toEqual([false]);
  });

  it('selects the actual posted refund instead of a charge or unused travel credit', () => {
    const expenses = [expense('charge', 100), expense('travel_credit', 100), expense('refund', 100)];
    const report = matchStatementToProject(statementRows('', 100), expenses, project);

    expect(report.matched.map((item) => item.matchedExpense?.entryType)).toEqual(['refund']);
    expect(report.missingReceipts).toEqual([]);
  });

  it('leaves a posted refund unmatched when only a travel credit was recorded', () => {
    const report = matchStatementToProject(statementRows('', 100), [expense('travel_credit', 100)], project);

    expect(report.matched).toEqual([]);
    expect(report.amountMismatches).toEqual([]);
    expect(report.missingReceipts).toHaveLength(1);
  });

  it('still matches a card charge to a cancellation fee', () => {
    const report = matchStatementToProject(statementRows(100, ''), [expense('cancellation_fee', 100)], project);

    expect(report.matched.map((item) => item.matchedExpense?.entryType)).toEqual(['cancellation_fee']);
  });

  it('still reports amount discrepancies between two refunds', () => {
    const report = matchStatementToProject(statementRows('', 100), [expense('refund', 110)], project);

    expect(report.amountMismatches.map((item) => item.amountDelta)).toEqual([-10]);
  });
});
