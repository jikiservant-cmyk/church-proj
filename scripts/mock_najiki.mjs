// Minimal mock of the Na'jiki partner API for local billing tests.
// Mirrors the real contract: Bearer app key, POST /api/payments ->
// {paymentId, reference, status}, GET /api/payments/:reference, and a
// signed settle webhook (X-Najiki-Timestamp / X-Najiki-Signature t=,v=HMAC).
// Usage: MOCK_WEBHOOK_URL=http://localhost:3000/api/billing/webhook node scripts/mock_najiki.mjs
import http from 'node:http'
import crypto from 'node:crypto'

const PORT = 4555
const API_KEY = 'mock-api-key'
const SECRET = 'mock-webhook-secret'
const WEBHOOK_URL = process.env.MOCK_WEBHOOK_URL || 'http://localhost:3000/api/billing/webhook'
let n = 0
const intents = new Map()

function sign(bodyStr) {
  const ts = Date.now()
  const v = crypto.createHmac('sha256', SECRET).update(`${ts}.${bodyStr}`).digest('hex')
  return {
    'X-Najiki-Timestamp': String(ts),
    'X-Najiki-Signature': `t=${ts},v=${v}`,
    'X-Najiki-Notification': 'true',
    'Content-Type': 'application/json'
  }
}

async function fireWebhook(intent) {
  const payload = {
    paymentIntentId: intent.paymentId,
    reference: intent.reference,
    status: 'success',
    amount: intent.amount,
    currency: intent.currency,
    providerPaymentId: 'mock-prov-1',
    failureReason: null,
    externalEntityId: intent.externalEntityId,
    tenantId: null,
    tenantCode: null,
    paymentType: 'SUBSCRIPTION',
    paymentTypeCode: 'SUBSCRIPTION',
    metadata: intent.metadata
  }
  const body = JSON.stringify(payload)
  try {
    const r = await fetch(WEBHOOK_URL, { method: 'POST', headers: sign(body), body })
    console.log(`webhook ${intent.reference} -> HTTP ${r.status}`)
  } catch (e) {
    console.log('webhook failed:', e.message)
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost')
  const json = (code, obj) => {
    res.writeHead(code, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(obj))
  }
  if (url.pathname === '/api/health') return json(200, { ok: true, mock: 'najiki' })

  if (req.method === 'POST' && url.pathname === '/api/payments') {
    if (req.headers.authorization !== `Bearer ${API_KEY}`) {
      return json(401, { error: 'Missing or invalid authorization header' })
    }
    let raw = ''
    for await (const c of req) raw += c
    let body = {}
    try {
      body = JSON.parse(raw)
    } catch {
      return json(400, { error: 'Invalid JSON body' })
    }
    n++
    const intent = {
      paymentId: 'mock-' + n,
      reference: `MOCKCP-${Date.now().toString(36).toUpperCase()}-${n}`,
      status: 'pending',
      amount: body.amount,
      currency: body.currency || 'UGX',
      externalEntityId: body.externalEntityId,
      metadata: body.metadata || {},
      phoneNumber: body.phoneNumber
    }
    intents.set(intent.reference, intent)
    console.log(`intent ${intent.reference} amount=${intent.amount} ext=${intent.externalEntityId}`)
    json(200, {
      paymentId: intent.paymentId,
      reference: intent.reference,
      status: 'pending',
      credentialSource: 'platform-fee',
      providerPaymentId: '',
      failureReason: null
    })
    setTimeout(() => {
      intent.status = 'success'
      fireWebhook(intent)
    }, 2500)
    return
  }

  const m = url.pathname.match(/^\/api\/payments\/(.+)$/)
  if (req.method === 'GET' && m) {
    if (req.headers.authorization !== `Bearer ${API_KEY}`) {
      return json(401, { error: 'Missing or invalid authorization header' })
    }
    const intent = intents.get(decodeURIComponent(m[1]))
    if (!intent) return json(404, { error: 'Unknown reference' })
    return json(200, {
      paymentId: intent.paymentId,
      reference: intent.reference,
      status: intent.status,
      amount: intent.amount,
      currency: intent.currency,
      externalEntityId: intent.externalEntityId,
      metadata: intent.metadata
    })
  }

  json(404, { error: 'not found' })
})

server.listen(PORT, '0.0.0.0', () => console.log(`mock najiki listening on :${PORT}`))
