// Billing plans for Church Projection.
//
// FALLBACK defaults only. The authoritative catalogue lives in the
// projection.billing_plans table (seeded from these values): the server
// reads price/period from the DB at checkout and at settlement, so a price
// change there takes effect immediately with no deploy. amountMajor is in
// major currency units (UGX has no minor unit). Checkout always charges
// server-side, never from the browser. Subscription payments go through the Na'jiki gateway with
// paymentTypeCode 'SUBSCRIPTION' (a platform-fee type there), so settled
// money is platform revenue, never a tenant-wallet credit.

export const PLANS = {
  free: {
    id: 'free',
    name: 'Free',
    amountMajor: 0,
    currency: 'UGX',
    periodDays: 0,
    maxDisplays: 2,
    allowAutoListen: true,
    blurb: 'Full projection for up to 2 displays — worship auto-listen included.'
  },
  starter: {
    id: 'starter',
    name: 'Starter',
    amountMajor: 15000,
    currency: 'UGX',
    periodDays: 30,
    maxDisplays: null,
    allowAutoListen: true,
    blurb: 'For growing churches — priority support and unlimited displays.'
  },
  growth: {
    id: 'growth',
    name: 'Growth',
    amountMajor: 40000,
    currency: 'UGX',
    periodDays: 30,
    maxDisplays: null,
    allowAutoListen: true,
    blurb: 'For large churches and conferences — everything in Starter, plus multi-campus.'
  }
}

export const PLAN_LIST = Object.values(PLANS)

export function getPlan(id) {
  return PLANS[id] || PLANS.free
}

export function formatMoney(amountMajor, currency = 'UGX') {
  return `${currency} ${Number(amountMajor || 0).toLocaleString('en-US')}`
}
