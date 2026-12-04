// Dev-only console logging. Production builds drop these so a manager's device
// is not narrating every load into the console (and the log text carries
// roster/team counts that have no business in a shared screenshot).
// Errors and warnings are NOT routed through here — those stay on console.
export const log = import.meta.env?.DEV ? (...a) => console.log(...a) : () => {};
