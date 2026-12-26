export function normalizeFriendQuery(value) {
  return String(value ?? '')
    .trim()
    .replace(/^@/, '')
    .toLowerCase();
}

export function exactUsernameMatch(query, results) {
  const username = normalizeFriendQuery(query);
  if (!/^[a-z0-9._]{2,32}$/.test(username)) return null;
  const exact = results.filter((person) => normalizeFriendQuery(person.username) === username);
  return exact.length === 1 ? exact[0] : null;
}
