export function calculate(input) {
  if (!/^\d+$/.test(input)) throw new Error('not a number');
  return Number(input);
}
