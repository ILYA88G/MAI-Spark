export const descriptionLimit = 300;
export const minimumRegistrationAge = 16;

const moscowDateFormat = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Moscow' });

export function moscowToday(now = Date.now()) {
  return moscowDateFormat.format(now);
}

export function hasMinimumRegistrationAge(birthDate, today = moscowToday()) {
  const cutoffYear = Number(today.slice(0, 4)) - minimumRegistrationAge;
  return birthDate <= `${String(cutoffYear).padStart(4, '0')}${today.slice(4)}`;
}