function capitalize(word) {
  return word.charAt(0).toUpperCase() + word.slice(1);
}

// Greeting shown on the home page.
export function greet(user) {
  return `Hello, ${capitalize(user.name)}!`;
}
