const test = require('node:test');
const assert = require('node:assert');
process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'http://localhost';
process.env.SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || 'test';
const { claimReferral, monthKey } = require('../src/services/referral');
const { balanceOf } = require('../src/services/credits');

const INVITER = '11111111-1111-4111-8111-111111111111';
const FRIEND = '22222222-2222-4222-8222-222222222222';
const now = new Date('2026-12-31T12:00:00Z');

function fakeDb() {
  const state = {
    users: { [INVITER]: { id: INVITER, credits_used: 0, credits_limit: 3600, last_reset: now.toISOString(), referral_bonus_credits: 0, referral_bonus_month: null } },
    referrals: [],
  };
  const db = {
    from(table) {
      const q = { table, filters: [] };
      q.select = () => q;
      q.eq = (k, v) => { q.filters.push([k, v]); return q; };
      q.gte = () => q;
      q.single = async () => ({ data: state.users[q.filters[0][1]] || null });
      q.insert = async (row) => {
        if (state.referrals.some(r => r.invitee_id === row.invitee_id)) return { error: { message: 'duplicate key unique' } };
        state.referrals.push({ ...row, created_at: now.toISOString() }); return { error: null };
      };
      q.update = (patch) => ({ eq: async (k, v) => { Object.assign(state.users[v], patch); return { error: null }; } });
      q.delete = () => ({ eq: async () => ({ error: null }) });
      q.then = (resolve) => resolve({ count: state.referrals.length, data: state.referrals });
      return q;
    },
  };
  return { db, state };
}

test('friend signup awards inviter +1000: 3600 -> 4600', async () => {
  const { db, state } = fakeDb();
  const r = await claimReferral({ id: FRIEND, created_at: now.toISOString() }, INVITER, db, now);
  assert.equal(r.ok, true); assert.equal(r.credits_awarded, 1000);
  assert.equal(r.inviter_limit, 4600); assert.equal(r.inviter_balance, 4600);
  assert.equal(state.users[INVITER].referral_bonus_credits, 1000);
  // added to remaining: if inviter had used 600, balance = 4000
  assert.equal(balanceOf({ ...state.users[INVITER], credits_used: 600 }, now).balance, 4000);
  // bonus does not carry into next month
  assert.equal(balanceOf(state.users[INVITER], new Date('2027-01-15T12:00:00Z')).limit, 3600);
});

test('once per new user, no self, old user rejected', async () => {
  const { db } = fakeDb();
  const friend = { id: FRIEND, created_at: now.toISOString() };
  assert.equal((await claimReferral(friend, INVITER, db, now)).ok, true);
  assert.equal((await claimReferral(friend, INVITER, db, now)).code, 'already_claimed');
  assert.equal((await claimReferral({ id: INVITER, created_at: now.toISOString() }, INVITER, db, now)).code, 'self_referral');
  assert.equal((await claimReferral({ id: FRIEND, created_at: '2026-01-01T00:00:00Z' }, INVITER, db, now)).code, 'not_new_user');
  assert.equal(monthKey(now), '2026-12');
});
