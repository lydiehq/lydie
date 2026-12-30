// For whatever Yjs calls, also by way of the provider, whose own listener tells of each change. An error thrown
// there leaves the transaction open for good, and the document never says again that it changed: what is
// typed from then on is neither stored nor sent. `recover` makes good what `run` did not get to.
export function yjsListener<A extends unknown[]>(
  what: string,
  run: (...args: A) => void,
  recover: (...args: A) => void,
): (...args: A) => void {
  return (...args) => {
    try {
      run(...args);
    } catch (error) {
      console.error(`sync: ${what} failed`, error);
      recover(...args);
    }
  };
}
