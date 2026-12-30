// Turn a church name into a URL slug: "Grace Church Kampala" -> "grace-church-kampala"
export function slugify(name) {
  return String(name || '')
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
}

export const ROLE_LABELS = {
  owner: 'Owner',
  admin: 'Admin',
  operator: 'Operator (projectionist)',
  pastor: 'Pastor',
  viewer: 'Viewer (display only)'
}

export const WRITE_ROLES = ['owner', 'admin', 'operator', 'pastor']
export const ADMIN_ROLES = ['owner', 'admin']

export function canWrite(role) {
  return WRITE_ROLES.includes(role)
}

export function isAdmin(role) {
  return ADMIN_ROLES.includes(role)
}
