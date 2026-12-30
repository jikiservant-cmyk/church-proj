// Helpers for publishing the live screen state (projection.projection_states)
// and logging an audit entry (projection.projection_history).
// The unique indexes are partial (one state per tenant+display, one default
// per tenant), so we look up the existing row first, then update or insert.

export async function saveProjectionState(
  supabase,
  { tenantId, displayId = null, serviceId = null, mode, payload = {}, userId = null }
) {
  let query = supabase
    .from('projection_states')
    .select('id')
    .eq('tenant_id', tenantId)
  query = displayId
    ? query.eq('display_id', displayId)
    : query.is('display_id', null)

  const { data: existing, error: lookupError } = await query.maybeSingle()
  if (lookupError) throw lookupError

  const row = {
    tenant_id: tenantId,
    display_id: displayId || null,
    service_id: serviceId || null,
    mode,
    payload,
    updated_by: userId || null,
    updated_at: new Date().toISOString()
  }

  if (existing?.id) {
    const { data, error } = await supabase
      .from('projection_states')
      .update(row)
      .eq('id', existing.id)
      .select('*')
      .single()
    if (error) throw error
    return data
  }

  const { data, error } = await supabase
    .from('projection_states')
    .insert(row)
    .select('*')
    .single()
  if (error) throw error
  return data
}

export async function logHistory(
  supabase,
  { tenantId, serviceId = null, displayId = null, userId = null, action, entityType = null, entityId = null, payload = {} }
) {
  // Best-effort audit logging — never block the projection flow on it.
  try {
    await supabase.from('projection_history').insert({
      tenant_id: tenantId,
      service_id: serviceId || null,
      display_id: displayId || null,
      user_id: userId || null,
      action,
      entity_type: entityType,
      entity_id: entityId ? String(entityId) : null,
      payload
    })
  } catch (_) {
    // ignore
  }
}
