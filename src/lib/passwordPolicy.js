// Shared password policy for the signup UI and POST /api/auth/signup.
// Public Supabase signups are disabled at the project level, so this server
// endpoint is the only account-creation path and enforces the same rules.
const COMMON_FRAGMENTS = [
  '123456',
  'password',
  'qwerty',
  'letmein',
  'admin123',
  'iloveyou',
  'abc123',
  '000000',
  '111111'
]

export function passwordError(password) {
  if (typeof password !== 'string' || password.length < 12) {
    return 'Password must be at least 12 characters.'
  }
  if (!/[A-Za-z]/.test(password) || !/\d/.test(password)) {
    return 'Password must include at least one letter and one number.'
  }
  const lower = password.toLowerCase()
  if (COMMON_FRAGMENTS.some((fragment) => lower.includes(fragment))) {
    return 'That password is too common. Choose a less guessable one.'
  }
  if (/(.)\1{7,}/.test(password)) {
    return 'Password must not repeat the same character many times.'
  }
  if (/0123456789|1234567890|abcdefghij|qwertyuiop/.test(lower)) {
    return 'Password must not contain long sequential runs.'
  }
  return null
}
