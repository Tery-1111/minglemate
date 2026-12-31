// Frontend minimum only. Existing users are not forced to change a shorter password.
export const MIN_PASSWORD_LENGTH = 8

export function passwordMeetsMinimum(password) {
  return String(password || '').length >= MIN_PASSWORD_LENGTH
}
