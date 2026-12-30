import { NextResponse } from 'next/server'

// Minimal public health probe: no schema/config fingerprinting.
export async function GET() {
  return NextResponse.json({
    ok: true,
    app: 'church-projection',
    time: new Date().toISOString()
  })
}
