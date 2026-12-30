import { NextResponse } from 'next/server'
import { createHash } from 'node:crypto'
import { createAdminClient } from '@/lib/supabase/admin'
import { ensureProfile, authenticateRequest } from '@/lib/provision'

export const runtime = 'nodejs'

// POST /api/invitations/accept { token }
// Adds the signed-in user to the inviting church with the invited role.
export async function POST(request) {
  const { user } = await authenticateRequest(request)
  if (!user) {
    return NextResponse.json({ error: 'You must be signed in.' }, { status: 401 })
  }

  let body
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400 })
  }
  const token = String(body.token || '').trim()
  // Invitations store only the SHA-256 hash of the token (see migration
  // projection_invitation_token_hash_only); existing emailed links still
  // work because the plaintext token in the URL hashes to the stored value.
  const tokenHash = createHash('sha256').update(token).digest('hex')
  if (!token) {
    return NextResponse.json({ error: 'Invitation token is required.' }, { status: 400 })
  }

  let admin
  try {
    admin = createAdminClient()
  } catch (e) {
    return NextResponse.json({ error: e.message }, { status: 500 })
  }

  try {
    const { data: invite, error } = await admin
      .from('invitations')
      .select('*')
      .eq('token_hash', tokenHash)
      .maybeSingle()
    if (error) throw error
    if (!invite) {
      return NextResponse.json({ error: 'Invitation not found.' }, { status: 404 })
    }
    if (invite.accepted_at) {
      return NextResponse.json({ error: 'This invitation was already used.' }, { status: 409 })
    }
    if (new Date(invite.expires_at) < new Date()) {
      return NextResponse.json({ error: 'This invitation has expired. Ask for a new one.' }, { status: 410 })
    }

    // The token is a bearer link, but it is issued to a specific email:
    // only that account may redeem it (prevents forwarded/stolen links from
    // being accepted by a different signed-in user).
    const invitedEmail = String(invite.email || '').trim().toLowerCase()
    const callerEmail = String(user.email || '').trim().toLowerCase()
    if (!invitedEmail || !callerEmail || invitedEmail !== callerEmail) {
      return NextResponse.json(
        {
          error:
            'This invitation was issued for a different email address. Sign in with the invited email account, then open the link again.'
        },
        { status: 403 }
      )
    }

    await ensureProfile(admin, user)

    const { error: memberError } = await admin.from('tenant_members').upsert(
      {
        tenant_id: invite.tenant_id,
        user_id: user.id,
        role: invite.role,
        invited_by: invite.invited_by
      },
      { onConflict: 'tenant_id,user_id' }
    )
    if (memberError) throw memberError

    await admin
      .from('invitations')
      .update({ accepted_at: new Date().toISOString() })
      .eq('id', invite.id)

    const { data: tenant } = await admin
      .from('tenants')
      .select('*')
      .eq('id', invite.tenant_id)
      .single()

    await admin.from('projection_history').insert({
      tenant_id: invite.tenant_id,
      user_id: user.id,
      action: 'tenant.member_joined',
      entity_type: 'invitation',
      entity_id: invite.id,
      payload: { role: invite.role }
    })

    return NextResponse.json({
      slug: tenant?.slug,
      tenantName: tenant?.name,
      role: invite.role
    })
  } catch (e) {
    return NextResponse.json({ error: e.message }, { status: 500 })
  }
}
